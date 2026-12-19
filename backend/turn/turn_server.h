#pragma once
// VoidTalk TURN relay (RFC 8656) — UDP and TCP from clients, UDP to peers, IPv4.
//
// WebRTC media is encrypted end to end with DTLS-SRTP; this server only moves
// opaque packets between two clients that cannot reach each other directly.
//
// Authentication uses the "TURN REST API" scheme that coturn also implements:
//   username   = "<unix expiry>:<uid>"
//   password   = base64(HMAC-SHA1(TURN_SECRET, username))
// The C++ API (/api/ice-servers) hands these out to signed-in users only.

#include <atomic>
#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <unordered_map>

#include "stun.h"

namespace turn {

struct Config {
  uint16_t listenPort = 3478;
  uint32_t externalIp = 0;          // public address advertised in XOR-RELAYED-ADDRESS (host order)
  uint16_t minRelayPort = 49152;
  uint16_t maxRelayPort = 49451;
  std::string realm = "voidtalk";
  std::string secret;               // shared with the API (TURN_SECRET)
  bool allowPrivatePeers = false;   // never in production: would let clients reach the VPC
  int maxAllocationsPerUser = 32;   // a mesh group call uses one per peer connection and transport
  int maxAllocationsTotal = 2000;
  uint32_t defaultLifetime = 600;
  uint32_t maxLifetime = 3600;
  int maxTcpConnections = 2000;
};

class Server {
 public:
  explicit Server(Config cfg);
  ~Server();
  // Runs until stop() is called (from a signal handler). Returns false if sockets can't be opened.
  bool run();
  void stop() { stop_ = true; }

 private:
  struct ClientKey {
    int transport;  // UDP listen fd, or the TCP connection fd
    Endpoint addr;
    bool operator<(const ClientKey& o) const {
      return transport != o.transport ? transport < o.transport : addr < o.addr;
    }
  };
  struct Channel {
    Endpoint peer;
    int64_t expires;
  };
  struct Allocation {
    ClientKey client;
    bool tcp = false;
    int relayFd = -1;
    uint16_t relayPort = 0;
    std::string username, uid;
    std::array<uint8_t, 16> key{};
    int64_t expires = 0;
    int64_t created = 0;
    TxId allocTxid{};
    std::string allocResponse;  // replayed if the client retransmits its Allocate
    std::unordered_map<uint32_t, int64_t> permissions;  // peer ip → expiry
    std::unordered_map<uint16_t, Channel> channels;     // channel → peer
    std::map<Endpoint, uint16_t> peerChannel;           // peer → channel
    uint64_t bytesIn = 0, bytesOut = 0;
  };
  struct TcpConn {
    Endpoint addr;
    std::string in, out;
    int64_t lastActive = 0;
  };
  enum class FdKind { UdpListen, TcpListen, TcpConn, Relay };

  Config cfg_;
  std::atomic<bool> stop_{false};
  int epfd_ = -1, udpFd_ = -1, tcpFd_ = -1;
  std::string nonceKey_;
  std::unordered_map<int, FdKind> fdKinds_;
  std::unordered_map<int, TcpConn> tcp_;
  std::map<ClientKey, std::unique_ptr<Allocation>> allocations_;
  std::unordered_map<int, Allocation*> byRelayFd_;
  std::unordered_map<uint16_t, Allocation*> byRelayPort_;
  std::unordered_map<std::string, int> perUser_;

  bool openSockets();
  void watch(int fd, FdKind kind, bool writable = false);
  void onUdpReadable();
  void onTcpAccept();
  void onTcpReadable(int fd);
  void onTcpWritable(int fd);
  void onRelayReadable(int fd);
  void closeTcp(int fd);
  void sweep();

  void onClientPacket(const ClientKey& from, const uint8_t* data, size_t len);
  void onRequest(const ClientKey& from, const Message& m);
  void onSendIndication(const ClientKey& from, const Message& m);
  void onChannelData(const ClientKey& from, const uint8_t* data, size_t len);

  void sendToClient(const ClientKey& to, const std::string& bytes);
  void relayToPeer(Allocation& a, const Endpoint& peer, const uint8_t* data, size_t len);
  void deliverFromPeer(Allocation& a, const Endpoint& from, const uint8_t* data, size_t len);

  // Long-term-credential check. On failure, sends the error response and returns false.
  bool authenticate(const ClientKey& from, const Message& m, std::string& username,
                    std::array<uint8_t, 16>& key);
  std::string makeNonce(const Endpoint& client) const;
  bool nonceValid(const std::string& nonce, const Endpoint& client) const;
  bool peerAllowed(const Endpoint& peer) const;
  void replyError(const ClientKey& to, const Message& m, int code, const std::string& reason,
                  const std::array<uint8_t, 16>* key = nullptr, bool withNonce = false);
  void freeAllocation(const ClientKey& key, const char* why);
};

}  // namespace turn
