#pragma once
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

namespace vt::firestore {

using json = nlohmann::json;

// Read a string field from a Firestore "fields" object
// ({"name": {"stringValue": "..."}}). Returns "" if missing / not a string.
std::string getString(const json& fields, const std::string& name);

// Every string in the array `fields[name]` (empty if missing).
std::vector<std::string> getStringArray(const json& fields, const std::string& name);

// `fields[name]` as a boolean (false if missing or not a boolean).
bool getBool(const json& fields, const std::string& name);

// True if `fields[name]` is an array containing the string `value`.
bool arrayContainsString(const json& fields, const std::string& name, const std::string& value);

// Simple equality query: documents of `collectionId` where field == value.
// Returns each matching document's {"path": relative path, "fields": {...}}.
std::vector<json> queryEquals(const std::string& collectionId, const std::string& field,
                              const std::string& value, int limit = 20);

// GET a document by path relative to the database root, e.g. "users/abc".
// Returns its "fields" object, or std::nullopt if it does not exist.
// Throws std::runtime_error on other errors.
std::optional<json> getDocument(const std::string& docPath);

// Update only the listed string fields of a document (other fields untouched).
void updateStringFields(const std::string& docPath,
                        const std::map<std::string, std::string>& values);

// Atomically add `amount` to integer counters in a document (created if
// missing) and set `setFields` (string values). Used for anonymous statistics.
void incrementCounters(const std::string& docPath, const std::vector<std::string>& counters,
                       const std::map<std::string, std::string>& setFields, int64_t amount = 1);

// Extract the path after ".../documents/" from a full resource name.
// "projects/p/databases/(default)/documents/chats/a/messages/b" -> "chats/a/messages/b"
std::string relativePath(const std::string& resourceName);

// Split "chats/a/messages/b" -> {"chats","a","messages","b"}
std::vector<std::string> splitPath(const std::string& path);

} // namespace vt::firestore
