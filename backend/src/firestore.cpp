#include "firestore.h"

#include <sstream>
#include <stdexcept>

#include "google_auth.h"
#include "http_client.h"
#include "util.h"

namespace vt::firestore {

namespace {

std::string docUrl(const std::string& docPath) {
  std::string encoded;
  for (const auto& seg : splitPath(docPath)) {
    if (!encoded.empty()) encoded += '/';
    encoded += urlEncode(seg);
  }
  return "https://firestore.googleapis.com/v1/projects/" + projectId() +
         "/databases/(default)/documents/" + encoded;
}

} // namespace

std::string getString(const json& fields, const std::string& name) {
  if (!fields.is_object()) return "";
  auto it = fields.find(name);
  if (it == fields.end() || !it->is_object()) return "";
  auto sv = it->find("stringValue");
  if (sv == it->end() || !sv->is_string()) return "";
  return sv->get<std::string>();
}

std::vector<std::string> getStringArray(const json& fields, const std::string& name) {
  std::vector<std::string> out;
  if (!fields.is_object() || !fields.contains(name)) return out;
  const json& arr = fields.at(name);
  if (!arr.is_object() || !arr.contains("arrayValue")) return out;
  for (const auto& v : arr.at("arrayValue").value("values", json::array())) {
    if (v.is_object() && v.contains("stringValue")) out.push_back(v.at("stringValue").get<std::string>());
  }
  return out;
}

bool getBool(const json& fields, const std::string& name) {
  if (!fields.is_object() || !fields.contains(name)) return false;
  const json& v = fields.at(name);
  return v.is_object() && v.contains("booleanValue") && v.at("booleanValue").is_boolean() && v.at("booleanValue").get<bool>();
}

bool arrayContainsString(const json& fields, const std::string& name, const std::string& value) {
  if (!fields.is_object() || !fields.contains(name)) return false;
  const json& arr = fields.at(name);
  if (!arr.is_object() || !arr.contains("arrayValue")) return false;
  const json values = arr.at("arrayValue").value("values", json::array());
  for (const auto& v : values) {
    if (v.is_object() && v.value("stringValue", std::string()) == value) return true;
  }
  return false;
}

std::vector<json> queryEquals(const std::string& collectionId, const std::string& field,
                              const std::string& value, int limit) {
  json body = {
      {"structuredQuery",
       {
           {"from", json::array({{{"collectionId", collectionId}}})},
           {"where",
            {{"fieldFilter",
              {{"field", {{"fieldPath", field}}}, {"op", "EQUAL"}, {"value", {{"stringValue", value}}}}}}},
           {"limit", limit},
       }},
  };
  const std::string url = "https://firestore.googleapis.com/v1/projects/" + projectId() +
                          "/databases/(default)/documents:runQuery";
  auto res = httpRequest("POST", url, {authHeader(), "Content-Type: application/json"}, body.dump());
  if (!res.ok()) {
    throw std::runtime_error("Firestore query " + collectionId + " failed: " +
                             (res.error.empty() ? std::to_string(res.status) + " " + res.body : res.error));
  }
  std::vector<json> out;
  for (const auto& row : json::parse(res.body)) {
    if (!row.contains("document")) continue;  // rows without a document carry only readTime
    const auto& d = row.at("document");
    out.push_back({{"path", relativePath(d.value("name", std::string()))},
                   {"fields", d.value("fields", json::object())}});
  }
  return out;
}

std::optional<json> getDocument(const std::string& docPath) {
  auto res = httpRequest("GET", docUrl(docPath), {authHeader()});
  if (res.status == 404) return std::nullopt;
  if (!res.ok()) {
    throw std::runtime_error("Firestore GET " + docPath + " failed: " +
                             (res.error.empty() ? std::to_string(res.status) + " " + res.body : res.error));
  }
  auto doc = json::parse(res.body);
  return doc.value("fields", json::object());
}

void updateStringFields(const std::string& docPath,
                        const std::map<std::string, std::string>& values) {
  std::string url = docUrl(docPath) + "?currentDocument.exists=true";
  json fields = json::object();
  for (const auto& [k, v] : values) {
    url += "&updateMask.fieldPaths=" + urlEncode(k);
    fields[k] = {{"stringValue", v}};
  }
  json body = {{"fields", fields}};
  auto res = httpRequest("PATCH", url, {authHeader(), "Content-Type: application/json"}, body.dump());
  if (!res.ok()) {
    throw std::runtime_error("Firestore PATCH " + docPath + " failed: " +
                             (res.error.empty() ? std::to_string(res.status) + " " + res.body : res.error));
  }
}

void incrementCounters(const std::string& docPath, const std::vector<std::string>& counters,
                       const std::map<std::string, std::string>& setFields, int64_t amount) {
  const std::string root = "projects/" + projectId() + "/databases/(default)/documents/";
  json fields = json::object();
  json mask = json::array();
  for (const auto& [k, v] : setFields) {
    fields[k] = {{"stringValue", v}};
    mask.push_back(k);
  }
  json transforms = json::array();
  for (const auto& c : counters) {
    transforms.push_back({{"fieldPath", c}, {"increment", {{"integerValue", std::to_string(amount)}}}});
  }
  json body = {{"writes", json::array({{
                  {"update", {{"name", root + docPath}, {"fields", fields}}},
                  {"updateMask", {{"fieldPaths", mask}}},
                  {"updateTransforms", transforms},
              }})}};
  const std::string url = "https://firestore.googleapis.com/v1/" + root.substr(0, root.size() - 1) + ":commit";
  auto res = httpRequest("POST", url, {authHeader(), "Content-Type: application/json"}, body.dump());
  if (!res.ok()) {
    throw std::runtime_error("Firestore increment " + docPath + " failed: " +
                             (res.error.empty() ? std::to_string(res.status) + " " + res.body : res.error));
  }
}

std::string relativePath(const std::string& resourceName) {
  const std::string marker = "/documents/";
  auto pos = resourceName.find(marker);
  return pos == std::string::npos ? resourceName : resourceName.substr(pos + marker.size());
}

std::vector<std::string> splitPath(const std::string& path) {
  std::vector<std::string> out;
  std::stringstream ss(path);
  std::string seg;
  while (std::getline(ss, seg, '/')) {
    if (!seg.empty()) out.push_back(seg);
  }
  return out;
}

} // namespace vt::firestore
