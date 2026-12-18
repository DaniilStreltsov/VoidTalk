#include "zego.h"

#include <ctime>
#include <memory>
#include <random>
#include <stdexcept>
#include <nlohmann/json.hpp>
#include <openssl/evp.h>
#include <openssl/rand.h>

#include "util.h"

namespace vt::zego {

namespace {

std::string aesCbcEncrypt(const std::string& plain, const std::string& key, const std::string& iv) {
  const EVP_CIPHER* cipher = nullptr;
  switch (key.size()) {
    case 16: cipher = EVP_aes_128_cbc(); break;
    case 24: cipher = EVP_aes_192_cbc(); break;
    case 32: cipher = EVP_aes_256_cbc(); break;
    default: throw std::runtime_error("Zego ServerSecret must be 16, 24 or 32 characters");
  }
  std::unique_ptr<EVP_CIPHER_CTX, decltype(&EVP_CIPHER_CTX_free)> ctx(EVP_CIPHER_CTX_new(), EVP_CIPHER_CTX_free);
  if (!ctx) throw std::runtime_error("EVP_CIPHER_CTX_new failed");

  std::string out(plain.size() + EVP_CIPHER_block_size(cipher), '\0');
  int len1 = 0, len2 = 0;
  auto* o = reinterpret_cast<unsigned char*>(out.data());
  if (EVP_EncryptInit_ex(ctx.get(), cipher, nullptr, reinterpret_cast<const unsigned char*>(key.data()),
                         reinterpret_cast<const unsigned char*>(iv.data())) != 1 ||
      EVP_EncryptUpdate(ctx.get(), o, &len1, reinterpret_cast<const unsigned char*>(plain.data()),
                        static_cast<int>(plain.size())) != 1 ||
      EVP_EncryptFinal_ex(ctx.get(), o + len1, &len2) != 1) {  // PKCS#7 padding (default)
    throw std::runtime_error("AES encryption failed");
  }
  out.resize(static_cast<size_t>(len1 + len2));
  return out;
}

// 16 random characters — Zego's reference implementation uses a printable IV.
std::string randomIv() {
  static const char* chars = "0123456789abcdefghijklmnopqrstuvwxyz";
  unsigned char rnd[16];
  if (RAND_bytes(rnd, sizeof(rnd)) != 1) throw std::runtime_error("RAND_bytes failed");
  std::string iv(16, '0');
  for (int i = 0; i < 16; ++i) iv[i] = chars[rnd[i] % 36];
  return iv;
}

void putBigEndian(std::string& buf, uint64_t v, int bytes) {
  for (int i = bytes - 1; i >= 0; --i) buf.push_back(static_cast<char>((v >> (8 * i)) & 0xFF));
}

} // namespace

std::string generateToken04(uint32_t appId, const std::string& userId, const std::string& serverSecret,
                            int64_t effectiveSeconds, const std::string& payload) {
  if (appId == 0) throw std::runtime_error("Zego appId is 0");
  if (userId.empty()) throw std::runtime_error("Zego userId is empty");

  int32_t nonce = 0;
  if (RAND_bytes(reinterpret_cast<unsigned char*>(&nonce), sizeof(nonce)) != 1) {
    throw std::runtime_error("RAND_bytes failed");
  }
  const int64_t now = static_cast<int64_t>(std::time(nullptr));
  const int64_t expire = now + effectiveSeconds;

  nlohmann::json info = {
      {"app_id", appId}, {"user_id", userId}, {"nonce", nonce},
      {"ctime", now},    {"expire", expire},  {"payload", payload},
  };

  const std::string iv = randomIv();
  const std::string encrypted = aesCbcEncrypt(info.dump(), serverSecret, iv);

  // Layout: expire(int64 BE) | ivLen(uint16 BE) | iv | cipherLen(uint16 BE) | cipher
  std::string packed;
  putBigEndian(packed, static_cast<uint64_t>(expire), 8);
  putBigEndian(packed, iv.size(), 2);
  packed += iv;
  putBigEndian(packed, encrypted.size(), 2);
  packed += encrypted;

  return "04" + base64Encode(packed);
}

std::string roomPrivilegePayload(const std::string& roomId) {
  nlohmann::json p = {
      {"room_id", roomId},
      {"privilege", {{"1", 1}, {"2", 1}}},  // 1 = login room, 2 = publish stream
      {"stream_id_list", nullptr},
  };
  return p.dump();
}

} // namespace vt::zego
