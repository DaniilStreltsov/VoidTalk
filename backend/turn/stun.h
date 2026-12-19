#pragma once
// Minimal STUN/TURN message codec (RFC 8489 STUN, RFC 8656 TURN).
// IPv4 only. Everything is plain bytes in, plain bytes out: no sockets here.

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace turn {

constexpr uint32_t kMagicCookie = 0x2112A442;

enum Method : uint16_t {
  kBinding = 0x001,
  kAllocate = 0x003,
  kRefresh = 0x004,
  kSend = 0x006,
  kData = 0x007,
  kCreatePermission = 0x008,
  kChannelBind = 0x009,
};

enum Class : uint8_t { kRequest = 0, kIndication = 1, kSuccess = 2, kError = 3 };

enum Attr : uint16_t {
  kMappedAddress = 0x0001,
  kUsername = 0x0006,
  kMessageIntegrity = 0x0008,
  kErrorCode = 0x0009,
  kChannelNumber = 0x000C,
  kLifetime = 0x000D,
  kXorPeerAddress = 0x0012,
  kDataAttr = 0x0013,
  kRealm = 0x0014,
  kNonce = 0x0015,
  kXorRelayedAddress = 0x0016,
  kRequestedAddressFamily = 0x0017,
  kRequestedTransport = 0x0019,
  kXorMappedAddress = 0x0020,
  kSoftware = 0x8022,
  kFingerprint = 0x8028,
};

// An IPv4 endpoint. `ip` is in host byte order.
struct Endpoint {
  uint32_t ip = 0;
  uint16_t port = 0;
  bool operator==(const Endpoint& o) const { return ip == o.ip && port == o.port; }
  bool operator<(const Endpoint& o) const { return ip != o.ip ? ip < o.ip : port < o.port; }
  std::string str() const;
};

struct EndpointHash {
  size_t operator()(const Endpoint& e) const { return (static_cast<size_t>(e.ip) << 16) ^ e.port; }
};

using TxId = std::array<uint8_t, 12>;

struct RawAttr {
  uint16_t type;
  size_t offset;  // offset of the attribute header inside the message
  std::string value;
};

// A parsed message. `raw` keeps the original bytes for integrity checks.
struct Message {
  uint16_t method = 0;
  Class cls = kRequest;
  TxId txid{};
  std::vector<RawAttr> attrs;
  std::string raw;

  const RawAttr* find(uint16_t type) const;
  std::optional<std::string> str(uint16_t type) const;
  std::optional<uint32_t> u32(uint16_t type) const;
  std::optional<Endpoint> xorAddress(uint16_t type) const;
};

// Decodes an XOR-*-ADDRESS attribute value (IPv4 only).
std::optional<Endpoint> decodeXorAddress(const std::string& value);

// True when the first bytes look like a STUN message (first two bits 00 + cookie).
bool looksLikeStun(const uint8_t* data, size_t len);

// Parses a complete STUN message. Returns nullopt for anything malformed.
std::optional<Message> parse(const uint8_t* data, size_t len);

// Checks MESSAGE-INTEGRITY (HMAC-SHA1) with the long-term key.
bool checkIntegrity(const Message& m, const std::array<uint8_t, 16>& key);

// Long-term credential key: MD5(username ":" realm ":" password).
std::array<uint8_t, 16> longTermKey(const std::string& username, const std::string& realm,
                                    const std::string& password);

// Builds a message attribute by attribute.
class Builder {
 public:
  Builder(uint16_t method, Class cls, const TxId& txid);
  Builder& attr(uint16_t type, const std::string& value);
  Builder& u32(uint16_t type, uint32_t v);
  Builder& xorAddress(uint16_t type, const Endpoint& ep);
  Builder& error(int code, const std::string& reason);
  // Finishes the message. With a key, appends MESSAGE-INTEGRITY; always appends FINGERPRINT.
  std::string finish(const std::array<uint8_t, 16>* key = nullptr);

 private:
  std::string buf_;
  TxId txid_;
  bool indication_;
  void setLength(size_t bodyLen);
};

uint16_t messageType(uint16_t method, Class cls);

// HMAC-SHA1 (raw 20 bytes) and helpers used by the REST credential scheme.
std::string hmacSha1(const std::string& key, const std::string& data);
std::string base64(const std::string& bytes);

}  // namespace turn
