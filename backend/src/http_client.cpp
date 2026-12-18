#include "http_client.h"

#include <cstdio>
#include <memory>
#include <curl/curl.h>

namespace vt {

namespace {

size_t writeToString(char* ptr, size_t size, size_t nmemb, void* userdata) {
  static_cast<std::string*>(userdata)->append(ptr, size * nmemb);
  return size * nmemb;
}

size_t writeToFile(char* ptr, size_t size, size_t nmemb, void* userdata) {
  return std::fwrite(ptr, size, nmemb, static_cast<FILE*>(userdata)) * size;
}

struct CurlDeleter { void operator()(CURL* c) const { curl_easy_cleanup(c); } };
struct SlistDeleter { void operator()(curl_slist* l) const { curl_slist_free_all(l); } };

HttpResponse perform(const std::string& method, const std::string& url, const Headers& headers,
                     const std::string* body, long timeoutSec, FILE* sink) {
  HttpResponse res;
  std::unique_ptr<CURL, CurlDeleter> curl(curl_easy_init());
  if (!curl) { res.error = "curl_easy_init failed"; return res; }

  curl_slist* rawList = nullptr;
  for (const auto& h : headers) rawList = curl_slist_append(rawList, h.c_str());
  std::unique_ptr<curl_slist, SlistDeleter> list(rawList);

  CURL* c = curl.get();
  curl_easy_setopt(c, CURLOPT_URL, url.c_str());
  curl_easy_setopt(c, CURLOPT_CUSTOMREQUEST, method.c_str());
  curl_easy_setopt(c, CURLOPT_HTTPHEADER, list.get());
  curl_easy_setopt(c, CURLOPT_TIMEOUT, timeoutSec);
  curl_easy_setopt(c, CURLOPT_CONNECTTIMEOUT, 10L);
  curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);  // required for multi-threaded use
  curl_easy_setopt(c, CURLOPT_FOLLOWLOCATION, 1L);

  if (body && (method != "GET")) {
    curl_easy_setopt(c, CURLOPT_POSTFIELDS, body->data());
    curl_easy_setopt(c, CURLOPT_POSTFIELDSIZE_LARGE, static_cast<curl_off_t>(body->size()));
  }

  if (sink) {
    curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, writeToFile);
    curl_easy_setopt(c, CURLOPT_WRITEDATA, sink);
  } else {
    curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, writeToString);
    curl_easy_setopt(c, CURLOPT_WRITEDATA, &res.body);
  }

  CURLcode rc = curl_easy_perform(c);
  if (rc != CURLE_OK) {
    res.error = curl_easy_strerror(rc);
    return res;
  }
  curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &res.status);
  return res;
}

} // namespace

void httpGlobalInit() { curl_global_init(CURL_GLOBAL_DEFAULT); }

HttpResponse httpRequest(const std::string& method, const std::string& url,
                         const Headers& headers, const std::string& body, long timeoutSec) {
  return perform(method, url, headers, &body, timeoutSec, nullptr);
}

HttpResponse httpDownloadToFile(const std::string& url, const Headers& headers,
                                const std::string& filePath, long timeoutSec) {
  FILE* f = std::fopen(filePath.c_str(), "wb");
  if (!f) {
    HttpResponse r;
    r.error = "cannot open " + filePath;
    return r;
  }
  HttpResponse r = perform("GET", url, headers, nullptr, timeoutSec, f);
  std::fclose(f);
  return r;
}

} // namespace vt
