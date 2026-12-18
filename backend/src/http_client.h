#pragma once
#include <string>
#include <vector>

namespace vt {

struct HttpResponse {
  long status = 0;
  std::string body;
  std::string error;  // transport error (DNS, TLS, timeout...), empty on success
  bool ok() const { return error.empty() && status >= 200 && status < 300; }
};

using Headers = std::vector<std::string>;  // each entry: "Name: value"

// Call once at start-up, before any thread uses libcurl.
void httpGlobalInit();

HttpResponse httpRequest(const std::string& method, const std::string& url,
                         const Headers& headers = {}, const std::string& body = "",
                         long timeoutSec = 30);

// Streams the response body into a file (for large downloads).
HttpResponse httpDownloadToFile(const std::string& url, const Headers& headers,
                                const std::string& filePath, long timeoutSec = 120);

} // namespace vt
