#pragma once
#include <string>

namespace vt::storage {

struct ObjectRef {
  std::string bucket;
  std::string path;  // decoded object name, e.g. "attachments/chat1/123_voice.webm"
};

// Parse a Firebase download URL:
// https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<url-encoded path>?alt=media&token=...
bool parseFirebaseDownloadUrl(const std::string& url, ObjectRef& out);

// Build a Firebase-style download URL with an access token.
std::string firebaseDownloadUrl(const ObjectRef& obj, const std::string& downloadToken);

// Download an object to a local file. Throws std::runtime_error on failure.
void download(const ObjectRef& obj, const std::string& localPath);

// Upload a local file. `downloadToken` is stored as
// metadata.firebaseStorageDownloadTokens so the Firebase URL works.
void upload(const ObjectRef& obj, const std::string& localPath, const std::string& contentType,
            const std::string& downloadToken);

} // namespace vt::storage
