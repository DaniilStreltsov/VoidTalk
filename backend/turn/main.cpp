// voidtalk-turn — STUN/TURN relay for VoidTalk calls.
//
// Runs on a small Compute Engine VM (Cloud Run can't receive UDP).
// Configuration (environment variables):
//   TURN_PORT            listen port for UDP and TCP            (default 3478)
//   RELAY_MIN_PORT/MAX   UDP relay port range                    (default 49152-49451)
//   EXTERNAL_IP          public IPv4 of the VM; read from the GCE metadata server if unset
//   TURN_REALM           realm                                   (default "voidtalk")
//   TURN_SECRET          shared secret, or instead:
//   TURN_SECRET_RESOURCE Secret Manager version to read it from, e.g.
//                        projects/<p>/secrets/turn-secret/versions/latest
//                        (uses the VM's service account; the secret never sits in VM metadata)
//   ALLOW_PRIVATE_PEERS  "1" only for local testing

#include <arpa/inet.h>

#include <csignal>
#include <string>

#include <nlohmann/json.hpp>

#include "google_auth.h"
#include "http_client.h"
#include "turn_server.h"
#include "util.h"

namespace {

turn::Server* g_server = nullptr;

bool parseIp(const std::string& s, uint32_t& out) {
  in_addr a{};
  if (inet_pton(AF_INET, s.c_str(), &a) != 1) return false;
  out = ntohl(a.s_addr);
  return true;
}

std::string metadataExternalIp() {
  auto r = vt::httpRequest("GET",
                           "http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/"
                           "access-configs/0/external-ip",
                           {"Metadata-Flavor: Google"}, "", 5);
  return r.ok() ? r.body : "";
}

std::string secretFromManager(const std::string& resource) {
  auto r = vt::httpRequest("GET", "https://secretmanager.googleapis.com/v1/" + resource + ":access",
                           {vt::authHeader()}, "", 15);
  if (!r.ok()) throw std::runtime_error("Secret Manager returned " + std::to_string(r.status) + " " + r.error);
  std::string out;
  if (!vt::base64Decode(nlohmann::json::parse(r.body).at("payload").at("data").get<std::string>(), out))
    throw std::runtime_error("secret payload is not base64");
  while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) out.pop_back();
  return out;
}

}  // namespace

int main() {
  vt::httpGlobalInit();
  turn::Config cfg;
  try {
    cfg.listenPort = static_cast<uint16_t>(std::stoi(vt::getEnv("TURN_PORT", "3478")));
    cfg.minRelayPort = static_cast<uint16_t>(std::stoi(vt::getEnv("RELAY_MIN_PORT", "49152")));
    cfg.maxRelayPort = static_cast<uint16_t>(std::stoi(vt::getEnv("RELAY_MAX_PORT", "49451")));
    cfg.realm = vt::getEnv("TURN_REALM", "voidtalk");
    cfg.allowPrivatePeers = vt::getEnv("ALLOW_PRIVATE_PEERS") == "1";

    std::string ip = vt::getEnv("EXTERNAL_IP");
    if (ip.empty()) ip = metadataExternalIp();
    if (!parseIp(ip, cfg.externalIp)) {
      vt::logError("Set EXTERNAL_IP to this server's public IPv4 address");
      return 1;
    }

    cfg.secret = vt::getEnv("TURN_SECRET");
    if (cfg.secret.empty()) {
      const std::string resource = vt::getEnv("TURN_SECRET_RESOURCE");
      if (!resource.empty()) cfg.secret = secretFromManager(resource);
    }
    if (cfg.secret.size() < 16) {
      vt::logError("TURN_SECRET (or TURN_SECRET_RESOURCE) must provide a secret of at least 16 characters");
      return 1;
    }
    if (cfg.minRelayPort > cfg.maxRelayPort) {
      vt::logError("RELAY_MIN_PORT must not exceed RELAY_MAX_PORT");
      return 1;
    }
  } catch (const std::exception& e) {
    vt::logError(std::string("Configuration error: ") + e.what());
    return 1;
  }
  if (cfg.allowPrivatePeers) vt::logWarn("ALLOW_PRIVATE_PEERS=1 — for local testing only");

  turn::Server server(cfg);
  g_server = &server;
  std::signal(SIGTERM, [](int) { if (g_server) g_server->stop(); });
  std::signal(SIGINT, [](int) { if (g_server) g_server->stop(); });
  std::signal(SIGPIPE, SIG_IGN);
  return server.run() ? 0 : 1;
}
