#include "firebase_auth.h"

#include <chrono>
#include <ctime>
#include <map>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/x509.h>

#include "google_auth.h"
#include "http_client.h"
#include "util.h"

namespace vt::firebase_auth {

using json = nlohmann::json;

namespace {

const char* kCertsUrl =
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

std::mutex g_certMutex;
std::map<std::string, std::string> g_certs;  // kid -> PEM certificate
std::chrono::steady_clock::time_point g_certsFetched{};
// steady_clock counts from boot, so on a freshly started instance "now" can be
// less than a minute after the zero time point: track the first fetch
// explicitly instead of comparing against it.
bool g_certsEverFetched = false;

// Google rotates these keys every few hours; refresh hourly, or sooner when a
// token names an unknown key id (at most once a minute).
bool certForKid(const std::string& kid, std::string& pem) {
  std::lock_guard<std::mutex> lock(g_certMutex);
  auto now = std::chrono::steady_clock::now();
  bool stale = !g_certsEverFetched || now - g_certsFetched > std::chrono::hours(1);
  bool unknown = g_certs.find(kid) == g_certs.end();
  if (stale || (unknown && now - g_certsFetched > std::chrono::minutes(1))) {
    auto res = httpRequest("GET", kCertsUrl, {}, "", 10);
    if (res.ok()) {
      try {
        auto j = json::parse(res.body);
        std::map<std::string, std::string> fresh;
        for (auto it = j.begin(); it != j.end(); ++it) fresh[it.key()] = it.value().get<std::string>();
        g_certs = std::move(fresh);
        g_certsFetched = now;
        g_certsEverFetched = true;
      } catch (const std::exception& e) {
        logError(std::string("Bad Firebase certs response: ") + e.what());
      }
    } else {
      logError("Fetching Firebase certs failed: " + (res.error.empty() ? std::to_string(res.status) : res.error));
    }
  }
  auto it = g_certs.find(kid);
  if (it == g_certs.end()) return false;
  pem = it->second;
  return true;
}

bool verifyRs256(const std::string& pem, const std::string& signingInput, const std::string& signature) {
  std::unique_ptr<BIO, decltype(&BIO_free)> bio(BIO_new_mem_buf(pem.data(), static_cast<int>(pem.size())), BIO_free);
  if (!bio) return false;
  std::unique_ptr<X509, decltype(&X509_free)> cert(PEM_read_bio_X509(bio.get(), nullptr, nullptr, nullptr), X509_free);
  if (!cert) return false;
  std::unique_ptr<EVP_PKEY, decltype(&EVP_PKEY_free)> key(X509_get_pubkey(cert.get()), EVP_PKEY_free);
  if (!key) return false;
  std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> ctx(EVP_MD_CTX_new(), EVP_MD_CTX_free);
  if (!ctx) return false;
  if (EVP_DigestVerifyInit(ctx.get(), nullptr, EVP_sha256(), nullptr, key.get()) != 1) return false;
  if (EVP_DigestVerifyUpdate(ctx.get(), signingInput.data(), signingInput.size()) != 1) return false;
  return EVP_DigestVerifyFinal(ctx.get(), reinterpret_cast<const unsigned char*>(signature.data()),
                               signature.size()) == 1;
}

} // namespace

std::string bearerToken(const std::string& header) {
  const std::string prefix = "Bearer ";
  if (header.size() <= prefix.size() || header.compare(0, prefix.size(), prefix) != 0) return "";
  return header.substr(prefix.size());
}

std::optional<std::string> verifyIdToken(const std::string& idToken, std::string& error) {
  auto dot1 = idToken.find('.');
  auto dot2 = dot1 == std::string::npos ? std::string::npos : idToken.find('.', dot1 + 1);
  if (dot2 == std::string::npos || idToken.find('.', dot2 + 1) != std::string::npos) {
    error = "malformed token";
    return std::nullopt;
  }

  std::string headerRaw, payloadRaw, signature;
  if (!base64Decode(idToken.substr(0, dot1), headerRaw) ||
      !base64Decode(idToken.substr(dot1 + 1, dot2 - dot1 - 1), payloadRaw) ||
      !base64Decode(idToken.substr(dot2 + 1), signature)) {
    error = "bad base64";
    return std::nullopt;
  }

  json header, payload;
  try {
    header = json::parse(headerRaw);
    payload = json::parse(payloadRaw);
  } catch (...) {
    error = "bad json";
    return std::nullopt;
  }

  if (header.value("alg", "") != "RS256") { error = "wrong alg"; return std::nullopt; }
  const std::string kid = header.value("kid", "");
  std::string pem;
  if (kid.empty() || !certForKid(kid, pem)) { error = "unknown key id"; return std::nullopt; }
  if (!verifyRs256(pem, idToken.substr(0, dot2), signature)) { error = "bad signature"; return std::nullopt; }

  const std::string project = projectId();
  const long long now = static_cast<long long>(std::time(nullptr));
  const long long skew = 300;  // tolerate 5 min clock skew

  auto num = [&](const char* k) -> long long {
    return payload.contains(k) && payload[k].is_number() ? payload[k].get<long long>() : -1;
  };
  if (payload.value("aud", "") != project) { error = "wrong audience"; return std::nullopt; }
  if (payload.value("iss", "") != "https://securetoken.google.com/" + project) { error = "wrong issuer"; return std::nullopt; }
  if (num("exp") < now) { error = "expired"; return std::nullopt; }
  if (num("iat") < 0 || num("iat") > now + skew) { error = "bad iat"; return std::nullopt; }
  if (num("auth_time") < 0 || num("auth_time") > now + skew) { error = "bad auth_time"; return std::nullopt; }

  const std::string sub = payload.value("sub", "");
  if (sub.empty() || sub.size() > 128) { error = "bad subject"; return std::nullopt; }
  return sub;
}

} // namespace vt::firebase_auth
