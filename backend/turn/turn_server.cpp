#include "turn_server.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/epoll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <random>
#include <vector>

#include <openssl/crypto.h>
#include <openssl/rand.h>

#include "util.h"

namespace turn {

namespace {

constexpr int64_t kPermissionLifetime = 300;  // RFC 8656 §9
constexpr int64_t kChannelLifetime = 600;     // RFC 8656 §12
constexpr int64_t kNonceLifetime = 600;
constexpr int64_t kTcpIdleWithoutAllocation = 60;
constexpr size_t kTcpMaxBuffer = 1 << 20;

int64_t mono() {
  return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
int64_t unixNow() {
  return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

sockaddr_in toSockaddr(const Endpoint& ep) {
  sockaddr_in sa{};
  sa.sin_family = AF_INET;
  sa.sin_port = htons(ep.port);
  sa.sin_addr.s_addr = htonl(ep.ip);
  return sa;
}
Endpoint fromSockaddr(const sockaddr_in& sa) { return {ntohl(sa.sin_addr.s_addr), ntohs(sa.sin_port)}; }

uint16_t rd16(const uint8_t* p) { return static_cast<uint16_t>(p[0] << 8 | p[1]); }

std::string hex(const std::string& bytes) {
  static const char* d = "0123456789abcdef";
  std::string out;
  for (unsigned char c : bytes) {
    out.push_back(d[c >> 4]);
    out.push_back(d[c & 15]);
  }
  return out;
}

// Addresses a relay must never send to: they would let any signed-in user
// reach the server's own network (cloud metadata, VPC hosts, localhost).
bool isPrivate(uint32_t ip) {
  const uint32_t a = ip >> 24;
  return a == 0 || a == 10 || a == 127 || (ip & 0xFFC00000u) == 0x64400000u /* 100.64/10 */ ||
         (ip >> 16) == 0xA9FEu /* 169.254/16 */ || (ip & 0xFFF00000u) == 0xAC100000u /* 172.16/12 */ ||
         (ip >> 8) == 0xC00000u /* 192.0.0/24 */ || (ip >> 16) == 0xC0A8u /* 192.168/16 */ ||
         (ip & 0xFFFE0000u) == 0xC6120000u /* 198.18/15 */ || ip >= 0xE0000000u /* multicast, reserved */;
}

TxId randomTxid() {
  static thread_local std::mt19937_64 rng{std::random_device{}()};
  TxId t;
  for (auto& b : t) b = static_cast<uint8_t>(rng());
  return t;
}

bool setNonBlocking(int fd) {
  int flags = fcntl(fd, F_GETFL, 0);
  return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

}  // namespace

Server::Server(Config cfg) : cfg_(std::move(cfg)) {
  nonceKey_.resize(32);
  RAND_bytes(reinterpret_cast<unsigned char*>(nonceKey_.data()), 32);
}

Server::~Server() {
  for (auto& [fd, kind] : fdKinds_) close(fd);
  if (epfd_ >= 0) close(epfd_);
}

void Server::watch(int fd, FdKind kind, bool writable) {
  epoll_event ev{};
  ev.events = EPOLLIN | (writable ? static_cast<uint32_t>(EPOLLOUT) : 0u);
  ev.data.fd = fd;
  if (fdKinds_.count(fd)) {
    epoll_ctl(epfd_, EPOLL_CTL_MOD, fd, &ev);
  } else {
    epoll_ctl(epfd_, EPOLL_CTL_ADD, fd, &ev);
    fdKinds_[fd] = kind;
  }
}

bool Server::openSockets() {
  epfd_ = epoll_create1(0);
  if (epfd_ < 0) return false;
  const sockaddr_in any = toSockaddr({INADDR_ANY, cfg_.listenPort});
  const int one = 1;

  udpFd_ = socket(AF_INET, SOCK_DGRAM, 0);
  int rcv = 4 << 20;
  setsockopt(udpFd_, SOL_SOCKET, SO_RCVBUF, &rcv, sizeof rcv);
  setsockopt(udpFd_, SOL_SOCKET, SO_SNDBUF, &rcv, sizeof rcv);
  setsockopt(udpFd_, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  if (udpFd_ < 0 || bind(udpFd_, reinterpret_cast<const sockaddr*>(&any), sizeof any) != 0 || !setNonBlocking(udpFd_)) {
    vt::logError(std::string("TURN: cannot bind UDP port: ") + std::strerror(errno));
    return false;
  }
  watch(udpFd_, FdKind::UdpListen);

  tcpFd_ = socket(AF_INET, SOCK_STREAM, 0);
  setsockopt(tcpFd_, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  if (tcpFd_ < 0 || bind(tcpFd_, reinterpret_cast<const sockaddr*>(&any), sizeof any) != 0 ||
      listen(tcpFd_, 256) != 0 || !setNonBlocking(tcpFd_)) {
    vt::logError(std::string("TURN: cannot listen on TCP port: ") + std::strerror(errno));
    return false;
  }
  watch(tcpFd_, FdKind::TcpListen);
  return true;
}

bool Server::run() {
  if (!openSockets()) return false;
  std::string publicIp = Endpoint{cfg_.externalIp, 0}.str();
  publicIp.resize(publicIp.size() - 2);  // drop ":0"
  vt::logInfo("TURN relay listening on udp/tcp :" + std::to_string(cfg_.listenPort) + ", relay ports " +
              std::to_string(cfg_.minRelayPort) + "-" + std::to_string(cfg_.maxRelayPort) + ", public address " +
              publicIp);
  epoll_event events[256];
  int64_t lastSweep = mono();
  while (!stop_) {
    const int n = epoll_wait(epfd_, events, 256, 500);
    if (n < 0) {
      if (errno == EINTR) continue;
      vt::logError(std::string("epoll_wait: ") + std::strerror(errno));
      return false;
    }
    for (int i = 0; i < n; ++i) {
      const int fd = events[i].data.fd;
      auto it = fdKinds_.find(fd);
      if (it == fdKinds_.end()) continue;
      switch (it->second) {
        case FdKind::UdpListen: onUdpReadable(); break;
        case FdKind::TcpListen: onTcpAccept(); break;
        case FdKind::Relay: onRelayReadable(fd); break;
        case FdKind::TcpConn:
          if (events[i].events & (EPOLLERR | EPOLLHUP)) {
            closeTcp(fd);
            break;
          }
          if (events[i].events & EPOLLIN) onTcpReadable(fd);
          if ((events[i].events & EPOLLOUT) && tcp_.count(fd)) onTcpWritable(fd);
          break;
      }
    }
    if (mono() != lastSweep) {
      lastSweep = mono();
      sweep();
    }
  }
  vt::logInfo("TURN relay stopped");
  return true;
}

// ─── Sockets ─────────────────────────────────────────────────────────────────

void Server::onUdpReadable() {
  uint8_t buf[65536];
  for (int i = 0; i < 256; ++i) {
    sockaddr_in sa{};
    socklen_t sl = sizeof sa;
    const ssize_t n = recvfrom(udpFd_, buf, sizeof buf, 0, reinterpret_cast<sockaddr*>(&sa), &sl);
    if (n <= 0) return;
    onClientPacket({udpFd_, fromSockaddr(sa)}, buf, static_cast<size_t>(n));
  }
}

void Server::onTcpAccept() {
  for (;;) {
    sockaddr_in sa{};
    socklen_t sl = sizeof sa;
    const int fd = accept(tcpFd_, reinterpret_cast<sockaddr*>(&sa), &sl);
    if (fd < 0) return;
    if (static_cast<int>(tcp_.size()) >= cfg_.maxTcpConnections || !setNonBlocking(fd)) {
      close(fd);
      continue;
    }
    const int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
    tcp_[fd] = TcpConn{fromSockaddr(sa), {}, {}, mono()};
    watch(fd, FdKind::TcpConn);
  }
}

void Server::onTcpReadable(int fd) {
  auto it = tcp_.find(fd);
  if (it == tcp_.end()) return;
  char buf[65536];
  for (;;) {
    const ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n == 0) return closeTcp(fd);
    if (n < 0) {
      if (errno == EAGAIN || errno == EWOULDBLOCK) break;
      return closeTcp(fd);
    }
    it->second.in.append(buf, static_cast<size_t>(n));
    if (it->second.in.size() > kTcpMaxBuffer) return closeTcp(fd);
  }
  it->second.lastActive = mono();

  // Frame the stream: STUN messages and (4-byte padded) ChannelData.
  const ClientKey key{fd, it->second.addr};
  size_t off = 0;
  for (;;) {
    auto conn = tcp_.find(fd);
    if (conn == tcp_.end()) return;
    std::string& in = conn->second.in;
    if (in.size() - off < 4) break;
    const auto* p = reinterpret_cast<const uint8_t*>(in.data() + off);
    size_t frame, payload;
    if ((p[0] & 0xC0) == 0x40) {
      payload = 4 + rd16(p + 2);
      frame = (payload + 3) & ~size_t{3};
    } else if ((p[0] & 0xC0) == 0) {
      if (in.size() - off < 20) break;
      payload = frame = 20 + rd16(p + 2);
    } else {
      return closeTcp(fd);
    }
    if (in.size() - off < frame) break;
    const std::string packet = in.substr(off, payload);
    off += frame;
    onClientPacket(key, reinterpret_cast<const uint8_t*>(packet.data()), packet.size());
  }
  if (auto conn = tcp_.find(fd); conn != tcp_.end()) conn->second.in.erase(0, off);
}

void Server::onTcpWritable(int fd) {
  auto it = tcp_.find(fd);
  if (it == tcp_.end()) return;
  std::string& out = it->second.out;
  while (!out.empty()) {
    const ssize_t n = send(fd, out.data(), out.size(), MSG_NOSIGNAL);
    if (n < 0) {
      if (errno == EAGAIN || errno == EWOULDBLOCK) break;
      return closeTcp(fd);
    }
    out.erase(0, static_cast<size_t>(n));
  }
  watch(fd, FdKind::TcpConn, !out.empty());
}

void Server::closeTcp(int fd) {
  // Allocations made over this connection die with it (RFC 8656 §3.1).
  std::vector<ClientKey> owned;
  for (auto it = allocations_.lower_bound(ClientKey{fd, {0, 0}}); it != allocations_.end() && it->first.transport == fd; ++it)
    owned.push_back(it->first);
  for (const auto& k : owned) freeAllocation(k, "connection closed");
  epoll_ctl(epfd_, EPOLL_CTL_DEL, fd, nullptr);
  close(fd);
  tcp_.erase(fd);
  fdKinds_.erase(fd);
}

void Server::onRelayReadable(int fd) {
  auto it = byRelayFd_.find(fd);
  if (it == byRelayFd_.end()) return;
  uint8_t buf[65536];
  for (int i = 0; i < 256; ++i) {
    sockaddr_in sa{};
    socklen_t sl = sizeof sa;
    const ssize_t n = recvfrom(fd, buf, sizeof buf, 0, reinterpret_cast<sockaddr*>(&sa), &sl);
    if (n <= 0) return;
    // freeAllocation can't run inside this loop, so `it` stays valid.
    deliverFromPeer(*it->second, fromSockaddr(sa), buf, static_cast<size_t>(n));
  }
}

void Server::sendToClient(const ClientKey& to, const std::string& bytes) {
  if (to.transport == udpFd_) {
    const sockaddr_in sa = toSockaddr(to.addr);
    sendto(udpFd_, bytes.data(), bytes.size(), 0, reinterpret_cast<const sockaddr*>(&sa), sizeof sa);
    return;
  }
  auto it = tcp_.find(to.transport);
  if (it == tcp_.end()) return;
  // A client that stops reading loses packets instead of growing memory (media is loss-tolerant).
  if (it->second.out.size() + bytes.size() > kTcpMaxBuffer) return;
  const bool wasEmpty = it->second.out.empty();
  it->second.out += bytes;
  if (!wasEmpty) return;  // EPOLLOUT is already armed
  std::string& out = it->second.out;
  const ssize_t n = send(to.transport, out.data(), out.size(), MSG_NOSIGNAL);
  if (n > 0) out.erase(0, static_cast<size_t>(n));
  if (!out.empty()) watch(to.transport, FdKind::TcpConn, true);
}

// ─── Relaying ────────────────────────────────────────────────────────────────

bool Server::peerAllowed(const Endpoint& peer) const {
  if (peer.port == 0) return false;
  if (peer.ip == cfg_.externalIp) return byRelayPort_.count(peer.port) > 0;  // our own relays only
  return cfg_.allowPrivatePeers || !isPrivate(peer.ip);
}

void Server::relayToPeer(Allocation& a, const Endpoint& peer, const uint8_t* data, size_t len) {
  a.bytesOut += len;
  if (peer.ip == cfg_.externalIp) {
    // Relay-to-relay on this server (both sides behind TURN): hand the packet over
    // directly instead of hair-pinning through the cloud NAT.
    auto it = byRelayPort_.find(peer.port);
    if (it != byRelayPort_.end()) deliverFromPeer(*it->second, Endpoint{cfg_.externalIp, a.relayPort}, data, len);
    return;
  }
  const sockaddr_in sa = toSockaddr(peer);
  sendto(a.relayFd, data, len, 0, reinterpret_cast<const sockaddr*>(&sa), sizeof sa);
}

void Server::deliverFromPeer(Allocation& a, const Endpoint& from, const uint8_t* data, size_t len) {
  const int64_t now = mono();
  auto perm = a.permissions.find(from.ip);
  if (perm == a.permissions.end() || perm->second < now) return;  // no permission: drop silently
  a.bytesIn += len;

  auto pc = a.peerChannel.find(from);
  if (pc != a.peerChannel.end()) {
    auto ch = a.channels.find(pc->second);
    if (ch != a.channels.end() && ch->second.expires >= now && len <= 0xFFFF) {
      std::string frame;
      frame.reserve(len + 8);
      frame.push_back(static_cast<char>(pc->second >> 8));
      frame.push_back(static_cast<char>(pc->second & 0xFF));
      frame.push_back(static_cast<char>(len >> 8));
      frame.push_back(static_cast<char>(len & 0xFF));
      frame.append(reinterpret_cast<const char*>(data), len);
      if (a.tcp)
        while (frame.size() % 4) frame.push_back('\0');
      sendToClient(a.client, frame);
      return;
    }
  }
  sendToClient(a.client, Builder(kData, kIndication, randomTxid())
                             .xorAddress(kXorPeerAddress, from)
                             .attr(kDataAttr, std::string(reinterpret_cast<const char*>(data), len))
                             .finish());
}

void Server::onClientPacket(const ClientKey& from, const uint8_t* data, size_t len) {
  if (len >= 4 && (data[0] & 0xC0) == 0x40) return onChannelData(from, data, len);
  auto m = parse(data, len);
  if (!m) return;
  if (m->cls == kRequest) return onRequest(from, *m);
  if (m->cls == kIndication && m->method == kSend) return onSendIndication(from, *m);
}

void Server::onChannelData(const ClientKey& from, const uint8_t* data, size_t len) {
  const uint16_t number = rd16(data);
  const size_t dataLen = rd16(data + 2);
  if (4 + dataLen > len) return;
  auto it = allocations_.find(from);
  if (it == allocations_.end()) return;
  Allocation& a = *it->second;
  auto ch = a.channels.find(number);
  if (ch == a.channels.end() || ch->second.expires < mono()) return;
  auto perm = a.permissions.find(ch->second.peer.ip);
  if (perm == a.permissions.end() || perm->second < mono()) return;
  relayToPeer(a, ch->second.peer, data + 4, dataLen);
}

void Server::onSendIndication(const ClientKey& from, const Message& m) {
  auto it = allocations_.find(from);
  if (it == allocations_.end()) return;
  auto peer = m.xorAddress(kXorPeerAddress);
  auto data = m.str(kDataAttr);
  if (!peer || !data || !peerAllowed(*peer)) return;
  Allocation& a = *it->second;
  auto perm = a.permissions.find(peer->ip);
  if (perm == a.permissions.end() || perm->second < mono()) return;
  relayToPeer(a, *peer, reinterpret_cast<const uint8_t*>(data->data()), data->size());
}

// ─── Requests ────────────────────────────────────────────────────────────────

std::string Server::makeNonce(const Endpoint& client) const {
  const std::string expiry = std::to_string(unixNow() + kNonceLifetime);
  return expiry + "-" + hex(hmacSha1(nonceKey_, expiry + "|" + std::to_string(client.ip))).substr(0, 24);
}

bool Server::nonceValid(const std::string& nonce, const Endpoint& client) const {
  const auto dash = nonce.find('-');
  if (dash == std::string::npos || dash == 0 || dash > 12) return false;
  const std::string expiry = nonce.substr(0, dash);
  if (!std::all_of(expiry.begin(), expiry.end(), ::isdigit) || std::stoll(expiry) < unixNow()) return false;
  const std::string expect = hex(hmacSha1(nonceKey_, expiry + "|" + std::to_string(client.ip))).substr(0, 24);
  const std::string got = nonce.substr(dash + 1);
  return got.size() == expect.size() && CRYPTO_memcmp(got.data(), expect.data(), expect.size()) == 0;
}

void Server::replyError(const ClientKey& to, const Message& m, int code, const std::string& reason,
                        const std::array<uint8_t, 16>* key, bool withNonce) {
  Builder b(m.method, kError, m.txid);
  b.error(code, reason);
  if (withNonce) {
    b.attr(kRealm, cfg_.realm);
    b.attr(kNonce, makeNonce(to.addr));
  }
  sendToClient(to, b.finish(key));
}

bool Server::authenticate(const ClientKey& from, const Message& m, std::string& username,
                          std::array<uint8_t, 16>& key) {
  auto user = m.str(kUsername);
  auto realm = m.str(kRealm);
  auto nonce = m.str(kNonce);
  if (!m.find(kMessageIntegrity) || !user || !realm || !nonce) {
    replyError(from, m, 401, "Unauthorized", nullptr, true);
    return false;
  }
  if (!nonceValid(*nonce, from.addr)) {
    replyError(from, m, 438, "Stale Nonce", nullptr, true);
    return false;
  }
  // "<expiry>:<uid>" — expired credentials are refused even with a valid MAC.
  const auto colon = user->find(':');
  const std::string expiry = user->substr(0, colon);
  if (colon == std::string::npos || colon == 0 || colon > 12 || colon + 1 >= user->size() ||
      !std::all_of(expiry.begin(), expiry.end(), ::isdigit) || std::stoll(expiry) < unixNow() ||
      *realm != cfg_.realm) {
    replyError(from, m, 401, "Unauthorized", nullptr, true);
    return false;
  }
  key = longTermKey(*user, cfg_.realm, base64(hmacSha1(cfg_.secret, *user)));
  if (!checkIntegrity(m, key)) {
    replyError(from, m, 401, "Unauthorized", nullptr, true);
    return false;
  }
  username = *user;
  return true;
}

void Server::onRequest(const ClientKey& from, const Message& m) {
  if (m.method == kBinding) {
    sendToClient(from, Builder(kBinding, kSuccess, m.txid).xorAddress(kXorMappedAddress, from.addr).finish());
    return;
  }
  if (m.method != kAllocate && m.method != kRefresh && m.method != kCreatePermission && m.method != kChannelBind) {
    replyError(from, m, 400, "Bad Request");
    return;
  }

  auto existing = allocations_.find(from);
  // A retransmitted Allocate gets the same answer again.
  if (m.method == kAllocate && existing != allocations_.end() && existing->second->allocTxid == m.txid) {
    sendToClient(from, existing->second->allocResponse);
    return;
  }

  std::string username;
  std::array<uint8_t, 16> key{};
  if (!authenticate(from, m, username, key)) return;
  const int64_t now = mono();

  if (m.method == kAllocate) {
    if (existing != allocations_.end()) return replyError(from, m, 437, "Allocation Mismatch", &key);
    auto transport = m.str(kRequestedTransport);
    if (!transport || transport->empty()) return replyError(from, m, 400, "Bad Request", &key);
    if (static_cast<uint8_t>((*transport)[0]) != 17) return replyError(from, m, 442, "Unsupported Transport Protocol", &key);
    if (auto fam = m.str(kRequestedAddressFamily); fam && !fam->empty() && static_cast<uint8_t>((*fam)[0]) != 0x01)
      return replyError(from, m, 440, "Address Family not Supported", &key);

    const std::string uid = username.substr(username.find(':') + 1);
    if (perUser_[uid] >= cfg_.maxAllocationsPerUser) return replyError(from, m, 486, "Allocation Quota Reached", &key);
    if (static_cast<int>(allocations_.size()) >= cfg_.maxAllocationsTotal)
      return replyError(from, m, 508, "Insufficient Capacity", &key);

    // Pick a free relay port at random (harder to guess than sequential).
    static thread_local std::mt19937 rng{std::random_device{}()};
    std::uniform_int_distribution<int> dist(cfg_.minRelayPort, cfg_.maxRelayPort);
    int fd = -1;
    uint16_t port = 0;
    for (int attempt = 0; attempt < 64 && fd < 0; ++attempt) {
      port = static_cast<uint16_t>(dist(rng));
      if (byRelayPort_.count(port)) continue;
      fd = socket(AF_INET, SOCK_DGRAM, 0);
      const sockaddr_in sa = toSockaddr({INADDR_ANY, port});
      if (fd < 0 || bind(fd, reinterpret_cast<const sockaddr*>(&sa), sizeof sa) != 0 || !setNonBlocking(fd)) {
        if (fd >= 0) close(fd);
        fd = -1;
      }
    }
    if (fd < 0) return replyError(from, m, 508, "Insufficient Capacity", &key);

    uint32_t lifetime = m.u32(kLifetime).value_or(cfg_.defaultLifetime);
    lifetime = std::min(std::max(lifetime, cfg_.defaultLifetime), cfg_.maxLifetime);

    auto a = std::make_unique<Allocation>();
    a->client = from;
    a->tcp = from.transport != udpFd_;
    a->relayFd = fd;
    a->relayPort = port;
    a->username = username;
    a->uid = uid;
    a->key = key;
    a->created = now;
    a->expires = now + lifetime;
    a->allocTxid = m.txid;
    a->allocResponse = Builder(kAllocate, kSuccess, m.txid)
                           .xorAddress(kXorRelayedAddress, {cfg_.externalIp, port})
                           .u32(kLifetime, lifetime)
                           .xorAddress(kXorMappedAddress, from.addr)
                           .finish(&key);
    sendToClient(from, a->allocResponse);
    watch(fd, FdKind::Relay);
    byRelayFd_[fd] = a.get();
    byRelayPort_[port] = a.get();
    perUser_[uid]++;
    vt::logInfo("allocation created for " + uid + (a->tcp ? " (tcp)" : " (udp)") + ", " +
                std::to_string(allocations_.size() + 1) + " active");
    allocations_[from] = std::move(a);
    return;
  }

  if (existing == allocations_.end()) return replyError(from, m, 437, "Allocation Mismatch", &key);
  Allocation& a = *existing->second;
  if (a.username != username) return replyError(from, m, 441, "Wrong Credentials", &key);

  if (m.method == kRefresh) {
    uint32_t lifetime = m.u32(kLifetime).value_or(cfg_.defaultLifetime);
    if (lifetime == 0) {
      sendToClient(from, Builder(kRefresh, kSuccess, m.txid).u32(kLifetime, 0).finish(&key));
      freeAllocation(from, "released");
      return;
    }
    lifetime = std::min(std::max(lifetime, cfg_.defaultLifetime), cfg_.maxLifetime);
    a.expires = now + lifetime;
    sendToClient(from, Builder(kRefresh, kSuccess, m.txid).u32(kLifetime, lifetime).finish(&key));
    return;
  }

  if (m.method == kCreatePermission) {
    std::vector<Endpoint> peers;
    for (const auto& attr : m.attrs) {
      if (attr.type != kXorPeerAddress) continue;
      auto peer = decodeXorAddress(attr.value);
      if (!peer) return replyError(from, m, 400, "Bad Request", &key);
      peers.push_back(*peer);
    }
    if (peers.empty()) return replyError(from, m, 400, "Bad Request", &key);
    // Permissions are per IP. Our own public IP is allowed here because
    // relayToPeer only ever delivers to this server's relay ports on it.
    for (const auto& p : peers)
      if (p.ip != cfg_.externalIp && !cfg_.allowPrivatePeers && isPrivate(p.ip))
        return replyError(from, m, 403, "Forbidden", &key);
    for (const auto& p : peers) a.permissions[p.ip] = now + kPermissionLifetime;
    sendToClient(from, Builder(kCreatePermission, kSuccess, m.txid).finish(&key));
    return;
  }

  // ChannelBind
  auto number = m.str(kChannelNumber);
  auto peer = m.xorAddress(kXorPeerAddress);
  if (!number || number->size() < 2 || !peer) return replyError(from, m, 400, "Bad Request", &key);
  const uint16_t ch = rd16(reinterpret_cast<const uint8_t*>(number->data()));
  if (ch < 0x4000 || ch > 0x4FFF) return replyError(from, m, 400, "Bad Request", &key);
  if (!peerAllowed(*peer)) return replyError(from, m, 403, "Forbidden", &key);
  if (auto c = a.channels.find(ch); c != a.channels.end() && !(c->second.peer == *peer))
    return replyError(from, m, 400, "Bad Request", &key);
  if (auto p = a.peerChannel.find(*peer); p != a.peerChannel.end() && p->second != ch)
    return replyError(from, m, 400, "Bad Request", &key);
  a.channels[ch] = Channel{*peer, now + kChannelLifetime};
  a.peerChannel[*peer] = ch;
  a.permissions[peer->ip] = now + kPermissionLifetime;
  sendToClient(from, Builder(kChannelBind, kSuccess, m.txid).finish(&key));
}

// ─── Housekeeping ────────────────────────────────────────────────────────────

void Server::freeAllocation(const ClientKey& key, const char* why) {
  auto it = allocations_.find(key);
  if (it == allocations_.end()) return;
  Allocation& a = *it->second;
  epoll_ctl(epfd_, EPOLL_CTL_DEL, a.relayFd, nullptr);
  close(a.relayFd);
  fdKinds_.erase(a.relayFd);
  byRelayFd_.erase(a.relayFd);
  byRelayPort_.erase(a.relayPort);
  if (--perUser_[a.uid] <= 0) perUser_.erase(a.uid);
  // Only sizes and duration are logged: no addresses, nothing about the content.
  vt::logInfo("allocation for " + a.uid + " " + why + " after " + std::to_string(mono() - a.created) + " s, " +
              std::to_string((a.bytesIn + a.bytesOut) / 1024) + " KiB relayed");
  allocations_.erase(it);
}

void Server::sweep() {
  const int64_t now = mono();
  std::vector<ClientKey> expired;
  for (auto& [key, a] : allocations_) {
    if (a->expires < now) {
      expired.push_back(key);
      continue;
    }
    for (auto it = a->permissions.begin(); it != a->permissions.end();)
      it = it->second < now ? a->permissions.erase(it) : std::next(it);
    for (auto it = a->channels.begin(); it != a->channels.end();) {
      if (it->second.expires < now) {
        a->peerChannel.erase(it->second.peer);
        it = a->channels.erase(it);
      } else {
        ++it;
      }
    }
  }
  for (const auto& k : expired) freeAllocation(k, "expired");

  std::vector<int> idle;
  for (const auto& [fd, conn] : tcp_) {
    auto first = allocations_.lower_bound(ClientKey{fd, {0, 0}});
    const bool hasAllocation = first != allocations_.end() && first->first.transport == fd;
    if (!hasAllocation && now - conn.lastActive > kTcpIdleWithoutAllocation) idle.push_back(fd);
  }
  for (int fd : idle) closeTcp(fd);
}

}  // namespace turn
