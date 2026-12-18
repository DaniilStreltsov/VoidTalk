#include "google_auth.h"

#include <algorithm>
#include <chrono>
#include <mutex>
#include <stdexcept>
#include <nlohmann/json.hpp>

#include "http_client.h"
#include "util.h"

namespace vt {

namespace {
const char* kMetadata = "http://metadata.google.internal/computeMetadata/v1/";

std::mutex g_tokenMutex;
std::string g_token;
std::chrono::steady_clock::time_point g_expiry{};

std::mutex g_projectMutex;
std::string g_project;
} // namespace

std::string accessToken() {
  if (auto local = getEnv("GOOGLE_OAUTH_ACCESS_TOKEN"); !local.empty()) return local;

  std::lock_guard<std::mutex> lock(g_tokenMutex);
  auto now = std::chrono::steady_clock::now();
  if (!g_token.empty() && now < g_expiry) return g_token;

  auto res = httpRequest("GET", std::string(kMetadata) + "instance/service-accounts/default/token",
                         {"Metadata-Flavor: Google"}, "", 5);
  if (!res.ok()) {
    throw std::runtime_error("metadata token request failed: " +
                             (res.error.empty() ? std::to_string(res.status) + " " + res.body : res.error));
  }
  auto j = nlohmann::json::parse(res.body);
  g_token = j.at("access_token").get<std::string>();
  int expiresIn = j.value("expires_in", 300);
  // Refresh one minute early
  g_expiry = now + std::chrono::seconds(std::max(30, expiresIn - 60));
  return g_token;
}

std::string authHeader() { return "Authorization: Bearer " + accessToken(); }

std::string projectId() {
  std::lock_guard<std::mutex> lock(g_projectMutex);
  if (!g_project.empty()) return g_project;

  g_project = getEnv("GOOGLE_CLOUD_PROJECT", getEnv("GCLOUD_PROJECT"));
  if (g_project.empty()) {
    auto res = httpRequest("GET", std::string(kMetadata) + "project/project-id",
                           {"Metadata-Flavor: Google"}, "", 5);
    if (!res.ok()) throw std::runtime_error("cannot determine project id; set GOOGLE_CLOUD_PROJECT");
    g_project = res.body;
  }
  return g_project;
}

} // namespace vt
