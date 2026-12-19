#include "stun.h"

#include <cstring>

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>

namespace turn {

namespace {

uint16_t rd16(const uint8_t* p) { return static_cast<uint16_t>(p[0] << 8 | p[1]); }
uint32_t rd32(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) << 24 | static_cast<uint32_t>(p[1]) << 16 |
         static_cast<uint32_t>(p[2]) << 8 | p[3];
}
void put16(std::string& b, uint16_t v) {
  b.push_back(static_cast<char>(v >> 8));
  b.push_back(static_cast<char>(v & 0xFF));
}
void put32(std::string& b, uint32_t v) {
  put16(b, static_cast<uint16_t>(v >> 16));
  put16(b, static_cast<uint16_t>(v & 0xFFFF));
}

uint32_t crc32(const std::string& data) {
  static uint32_t table[256];
  static bool ready = false;
  if (!ready) {
    for (uint32_t i = 0; i < 256; ++i) {
      uint32_t c = i;
      for (int k = 0; k < 8; ++k) c = (c & 1) ? 0xEDB88320u ^ (c >> 1) : c >> 1;
      table[i] = c;
    }
    ready = true;
  }
  uint32_t c = 0xFFFFFFFFu;
  for (unsigned char ch : data) c = table[(c ^ ch) & 0xFF] ^ (c >> 8);
  return c ^ 0xFFFFFFFFu;
}

}  // namespace

std::string Endpoint::str() const {
  return std::to_string(ip >> 24) + "." + std::to_string((ip >> 16) & 0xFF) + "." +
         std::to_string((ip >> 8) & 0xFF) + "." + std::to_string(ip & 0xFF) + ":" + std::to_string(port);
}

uint16_t messageType(uint16_t method, Class cls) {
  return static_cast<uint16_t>((method & 0x000F) | ((method & 0x0070) << 1) | ((method & 0x0F80) << 2) |
                               ((cls & 1) << 4) | ((cls & 2) << 7));
}

bool looksLikeStun(const uint8_t* data, size_t len) {
  return len >= 20 && (data[0] & 0xC0) == 0 && rd32(data + 4) == kMagicCookie;
}

std::optional<Message> parse(const uint8_t* data, size_t len) {
  if (!looksLikeStun(data, len)) return std::nullopt;
  const uint16_t type = rd16(data);
  const uint16_t bodyLen = rd16(data + 2);
  if (bodyLen % 4 != 0 || 20u + bodyLen != len) return std::nullopt;

  Message m;
  m.method = static_cast<uint16_t>((type & 0x000F) | ((type & 0x00E0) >> 1) | ((type & 0x3E00) >> 2));
  m.cls = static_cast<Class>(((type >> 4) & 1) | ((type >> 7) & 2));
  std::memcpy(m.txid.data(), data + 8, 12);
  m.raw.assign(reinterpret_cast<const char*>(data), len);

  size_t off = 20;
  bool afterIntegrity = false;
  while (off + 4 <= len) {
    const uint16_t at = rd16(data + off);
    const uint16_t alen = rd16(data + off + 2);
    if (off + 4 + alen > len) return std::nullopt;
    // Only FINGERPRINT may follow MESSAGE-INTEGRITY; anything else is ignored.
    if (!afterIntegrity || at == kFingerprint) {
      m.attrs.push_back({at, off, std::string(reinterpret_cast<const char*>(data + off + 4), alen)});
    }
    if (at == kMessageIntegrity) afterIntegrity = true;
    off += 4 + ((alen + 3u) & ~3u);
  }
  if (off != len) return std::nullopt;
  return m;
}

const RawAttr* Message::find(uint16_t type) const {
  for (const auto& a : attrs)
    if (a.type == type) return &a;
  return nullptr;
}

std::optional<std::string> Message::str(uint16_t type) const {
  if (auto a = find(type)) return a->value;
  return std::nullopt;
}

std::optional<uint32_t> Message::u32(uint16_t type) const {
  auto a = find(type);
  if (!a || a->value.size() < 4) return std::nullopt;
  return rd32(reinterpret_cast<const uint8_t*>(a->value.data()));
}

std::optional<Endpoint> decodeXorAddress(const std::string& value) {
  if (value.size() != 8) return std::nullopt;
  const auto* p = reinterpret_cast<const uint8_t*>(value.data());
  if (p[1] != 0x01) return std::nullopt;  // IPv4 only
  Endpoint ep;
  ep.port = static_cast<uint16_t>(rd16(p + 2) ^ (kMagicCookie >> 16));
  ep.ip = rd32(p + 4) ^ kMagicCookie;
  return ep;
}

std::optional<Endpoint> Message::xorAddress(uint16_t type) const {
  auto a = find(type);
  if (!a) return std::nullopt;
  return decodeXorAddress(a->value);
}

std::string hmacSha1(const std::string& key, const std::string& data) {
  unsigned char out[EVP_MAX_MD_SIZE];
  unsigned int outLen = 0;
  HMAC(EVP_sha1(), key.data(), static_cast<int>(key.size()), reinterpret_cast<const unsigned char*>(data.data()),
       data.size(), out, &outLen);
  return std::string(reinterpret_cast<char*>(out), outLen);
}

std::string base64(const std::string& bytes) {
  std::string out(4 * ((bytes.size() + 2) / 3) + 1, '\0');
  int n = EVP_EncodeBlock(reinterpret_cast<unsigned char*>(out.data()),
                          reinterpret_cast<const unsigned char*>(bytes.data()), static_cast<int>(bytes.size()));
  out.resize(n);
  return out;
}

std::array<uint8_t, 16> longTermKey(const std::string& username, const std::string& realm,
                                    const std::string& password) {
  const std::string in = username + ":" + realm + ":" + password;
  std::array<uint8_t, 16> key{};
  unsigned int len = 0;
  EVP_Digest(in.data(), in.size(), key.data(), &len, EVP_md5(), nullptr);
  return key;
}

bool checkIntegrity(const Message& m, const std::array<uint8_t, 16>& key) {
  const RawAttr* mi = m.find(kMessageIntegrity);
  if (!mi || mi->value.size() != 20) return false;
  std::string signed_ = m.raw.substr(0, mi->offset);
  const uint16_t adjusted = static_cast<uint16_t>(mi->offset - 20 + 24);
  signed_[2] = static_cast<char>(adjusted >> 8);
  signed_[3] = static_cast<char>(adjusted & 0xFF);
  const std::string mac = hmacSha1(std::string(reinterpret_cast<const char*>(key.data()), key.size()), signed_);
  return CRYPTO_memcmp(mac.data(), mi->value.data(), 20) == 0;
}

Builder::Builder(uint16_t method, Class cls, const TxId& txid) : txid_(txid), indication_(cls == kIndication) {
  put16(buf_, messageType(method, cls));
  put16(buf_, 0);
  put32(buf_, kMagicCookie);
  buf_.append(reinterpret_cast<const char*>(txid.data()), txid.size());
}

void Builder::setLength(size_t bodyLen) {
  buf_[2] = static_cast<char>((bodyLen >> 8) & 0xFF);
  buf_[3] = static_cast<char>(bodyLen & 0xFF);
}

Builder& Builder::attr(uint16_t type, const std::string& value) {
  put16(buf_, type);
  put16(buf_, static_cast<uint16_t>(value.size()));
  buf_ += value;
  while (buf_.size() % 4) buf_.push_back('\0');
  return *this;
}

Builder& Builder::u32(uint16_t type, uint32_t v) {
  std::string b;
  put32(b, v);
  return attr(type, b);
}

Builder& Builder::xorAddress(uint16_t type, const Endpoint& ep) {
  std::string b;
  b.push_back('\0');
  b.push_back('\x01');
  put16(b, static_cast<uint16_t>(ep.port ^ (kMagicCookie >> 16)));
  put32(b, ep.ip ^ kMagicCookie);
  return attr(type, b);
}

Builder& Builder::error(int code, const std::string& reason) {
  std::string b;
  put16(b, 0);
  b.push_back(static_cast<char>(code / 100));
  b.push_back(static_cast<char>(code % 100));
  b += reason;
  return attr(kErrorCode, b);
}

std::string Builder::finish(const std::array<uint8_t, 16>* key) {
  if (!indication_) attr(kSoftware, "voidtalk-turn");
  if (key) {
    setLength(buf_.size() - 20 + 24);
    const std::string mac = hmacSha1(std::string(reinterpret_cast<const char*>(key->data()), key->size()), buf_);
    attr(kMessageIntegrity, mac);
  }
  setLength(buf_.size() - 20 + 8);
  const uint32_t fp = crc32(buf_) ^ 0x5354554Eu;
  std::string b;
  put32(b, fp);
  attr(kFingerprint, b);
  return buf_;
}

}  // namespace turn
