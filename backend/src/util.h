#pragma once
#include <string>

namespace vt {

// Structured logging: one JSON object per line on stdout. Cloud Run forwards
// it to Cloud Logging, which understands the "severity" field.
void logInfo(const std::string& msg);
void logWarn(const std::string& msg);
void logError(const std::string& msg);

// Percent-encode everything except RFC 3986 unreserved characters
// (so "/" becomes "%2F" — what Firebase download URLs expect).
std::string urlEncode(const std::string& s);
std::string urlDecode(const std::string& s);

std::string uuidV4();

std::string base64Encode(const std::string& bytes);
// Accepts standard and URL-safe alphabets, with or without padding.
// Returns false on invalid input.
bool base64Decode(const std::string& in, std::string& out);

std::string getEnv(const char* name, const std::string& fallback = "");

} // namespace vt
