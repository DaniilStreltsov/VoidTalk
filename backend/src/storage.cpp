#include "storage.h"

#include <fstream>
#include <sstream>
#include <stdexcept>
#include <nlohmann/json.hpp>

#include "google_auth.h"
#include "http_client.h"
#include "util.h"

namespace vt::storage {

bool parseFirebaseDownloadUrl(const std::string& url, ObjectRef& out) {
  const std::string bMarker = "/v0/b/";
  const std::string oMarker = "/o/";
  auto b = url.find(bMarker);
  if (b == std::string::npos) return false;
  b += bMarker.size();
  auto o = url.find(oMarker, b);
  if (o == std::string::npos) return false;
  out.bucket = url.substr(b, o - b);
  auto start = o + oMarker.size();
  auto q = url.find('?', start);
  out.path = urlDecode(url.substr(start, q == std::string::npos ? std::string::npos : q - start));
  return !out.bucket.empty() && !out.path.empty();
}

std::string firebaseDownloadUrl(const ObjectRef& obj, const std::string& downloadToken) {
  return "https://firebasestorage.googleapis.com/v0/b/" + obj.bucket + "/o/" + urlEncode(obj.path) +
         "?alt=media&token=" + downloadToken;
}

void download(const ObjectRef& obj, const std::string& localPath) {
  const std::string url = "https://storage.googleapis.com/storage/v1/b/" + urlEncode(obj.bucket) +
                          "/o/" + urlEncode(obj.path) + "?alt=media";
  auto res = httpDownloadToFile(url, {authHeader()}, localPath);
  if (!res.ok()) {
    throw std::runtime_error("Storage download " + obj.path + " failed: " +
                             (res.error.empty() ? std::to_string(res.status) : res.error));
  }
}

void upload(const ObjectRef& obj, const std::string& localPath, const std::string& contentType,
            const std::string& downloadToken) {
  std::ifstream in(localPath, std::ios::binary);
  if (!in) throw std::runtime_error("cannot read " + localPath);
  std::stringstream data;
  data << in.rdbuf();

  nlohmann::json meta = {
      {"name", obj.path},
      {"contentType", contentType},
      {"metadata", {{"firebaseStorageDownloadTokens", downloadToken}}},
  };

  // multipart/related upload: part 1 = JSON metadata, part 2 = file bytes
  const std::string boundary = "voidtalk_" + uuidV4();
  std::string body;
  body += "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n";
  body += meta.dump() + "\r\n";
  body += "--" + boundary + "\r\nContent-Type: " + contentType + "\r\n\r\n";
  body += data.str() + "\r\n";
  body += "--" + boundary + "--\r\n";

  const std::string url = "https://storage.googleapis.com/upload/storage/v1/b/" +
                          urlEncode(obj.bucket) + "/o?uploadType=multipart";
  auto res = httpRequest("POST", url,
                         {authHeader(), "Content-Type: multipart/related; boundary=" + boundary},
                         body, 120);
  if (!res.ok()) {
    throw std::runtime_error("Storage upload " + obj.path + " failed: " +
                             (res.error.empty() ? std::to_string(res.status) + " " + res.body : res.error));
  }
}

} // namespace vt::storage
