// Minimal protobuf wire-format decoder for the messages in
// https://github.com/googleapis/google-cloudevents/blob/main/proto/google/events/cloud/firestore/v1/data.proto
//
//   DocumentEventData { Document value = 1; Document old_value = 2; DocumentMask update_mask = 3; }
//   Document          { string name = 1; map<string, Value> fields = 2;
//                       Timestamp create_time = 3; Timestamp update_time = 4; }
//   Value (oneof)     { NullValue null_value = 11; bool boolean_value = 1; int64 integer_value = 2;
//                       double double_value = 3; Timestamp timestamp_value = 10; string string_value = 17;
//                       bytes bytes_value = 18; string reference_value = 5; LatLng geo_point_value = 8;
//                       ArrayValue array_value = 9; MapValue map_value = 6; }
//   ArrayValue        { repeated Value values = 1; }
//   MapValue          { map<string, Value> fields = 1; }
//   map entry         { key = 1; value = 2; }
//   Timestamp         { int64 seconds = 1; int32 nanos = 2; }
//   LatLng            { double latitude = 1; double longitude = 2; }

#include "firestore_event.h"

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <stdexcept>
#include <string_view>

#include "util.h"

namespace vt::firestore_event {

using json = nlohmann::json;

namespace {

constexpr int kMaxDepth = 64;  // guards against maliciously deep nesting

enum WireType : uint32_t { kVarint = 0, kFixed64 = 1, kLen = 2, kFixed32 = 5 };

class Reader {
 public:
  explicit Reader(std::string_view data) : p_(data.data()), end_(data.data() + data.size()) {}

  bool done() const { return p_ >= end_; }

  uint64_t varint() {
    uint64_t result = 0;
    for (int shift = 0; shift < 64; shift += 7) {
      if (p_ >= end_) throw std::runtime_error("protobuf: truncated varint");
      uint8_t b = static_cast<uint8_t>(*p_++);
      result |= static_cast<uint64_t>(b & 0x7F) << shift;
      if (!(b & 0x80)) return result;
    }
    throw std::runtime_error("protobuf: varint too long");
  }

  void tag(uint32_t& field, uint32_t& wire) {
    uint64_t t = varint();
    field = static_cast<uint32_t>(t >> 3);
    wire = static_cast<uint32_t>(t & 7);
    if (field == 0) throw std::runtime_error("protobuf: field number 0");
  }

  std::string_view lengthDelimited() {
    uint64_t len = varint();
    if (len > static_cast<uint64_t>(end_ - p_)) throw std::runtime_error("protobuf: length out of range");
    std::string_view v(p_, static_cast<size_t>(len));
    p_ += len;
    return v;
  }

  uint64_t fixed64() {
    if (end_ - p_ < 8) throw std::runtime_error("protobuf: truncated fixed64");
    uint64_t v = 0;
    for (int i = 7; i >= 0; --i) v = (v << 8) | static_cast<uint8_t>(p_[i]);  // little-endian
    p_ += 8;
    return v;
  }

  void skip(uint32_t wire) {
    switch (wire) {
      case kVarint: varint(); break;
      case kFixed64: fixed64(); break;
      case kLen: lengthDelimited(); break;
      case kFixed32:
        if (end_ - p_ < 4) throw std::runtime_error("protobuf: truncated fixed32");
        p_ += 4;
        break;
      default: throw std::runtime_error("protobuf: unsupported wire type " + std::to_string(wire));
    }
  }

 private:
  const char* p_;
  const char* end_;
};

double asDouble(uint64_t bits) {
  double d;
  std::memcpy(&d, &bits, sizeof d);
  return d;
}

void expectWire(uint32_t got, uint32_t want) {
  if (got != want) throw std::runtime_error("protobuf: unexpected wire type");
}

// google.protobuf.Timestamp → RFC 3339 ("2026-01-02T03:04:05.123456789Z")
std::string decodeTimestamp(std::string_view data) {
  Reader r(data);
  int64_t seconds = 0;
  int64_t nanos = 0;
  while (!r.done()) {
    uint32_t f, w;
    r.tag(f, w);
    if (f == 1 && w == kVarint) seconds = static_cast<int64_t>(r.varint());
    else if (f == 2 && w == kVarint) nanos = static_cast<int32_t>(r.varint());
    else r.skip(w);
  }
  std::time_t t = static_cast<std::time_t>(seconds);
  std::tm tm{};
  gmtime_r(&t, &tm);
  char buf[64];
  std::snprintf(buf, sizeof buf, "%04d-%02d-%02dT%02d:%02d:%02d.%09lldZ", tm.tm_year + 1900, tm.tm_mon + 1,
                tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec, static_cast<long long>(nanos));
  return buf;
}

json decodeValue(std::string_view data, int depth);

// map<string, Value> entries are repeated messages {key = 1; value = 2}
void decodeMapEntry(std::string_view data, json& fields, int depth) {
  Reader r(data);
  std::string key;
  json value = json::object();
  while (!r.done()) {
    uint32_t f, w;
    r.tag(f, w);
    if (f == 1 && w == kLen) key = std::string(r.lengthDelimited());
    else if (f == 2 && w == kLen) value = decodeValue(r.lengthDelimited(), depth + 1);
    else r.skip(w);
  }
  fields[key] = std::move(value);
}

json decodeValue(std::string_view data, int depth) {
  if (depth > kMaxDepth) throw std::runtime_error("protobuf: nesting too deep");
  Reader r(data);
  json out = json::object();
  while (!r.done()) {
    uint32_t f, w;
    r.tag(f, w);
    switch (f) {
      case 11: expectWire(w, kVarint); r.varint(); out = {{"nullValue", nullptr}}; break;
      case 1: expectWire(w, kVarint); out = {{"booleanValue", r.varint() != 0}}; break;
      // The REST API encodes int64 as a string; keep that convention.
      case 2: expectWire(w, kVarint); out = {{"integerValue", std::to_string(static_cast<int64_t>(r.varint()))}}; break;
      case 3: expectWire(w, kFixed64); out = {{"doubleValue", asDouble(r.fixed64())}}; break;
      case 10: expectWire(w, kLen); out = {{"timestampValue", decodeTimestamp(r.lengthDelimited())}}; break;
      case 17: expectWire(w, kLen); out = {{"stringValue", std::string(r.lengthDelimited())}}; break;
      case 18: expectWire(w, kLen); out = {{"bytesValue", base64Encode(std::string(r.lengthDelimited()))}}; break;
      case 5: expectWire(w, kLen); out = {{"referenceValue", std::string(r.lengthDelimited())}}; break;
      case 8: {
        expectWire(w, kLen);
        Reader g(r.lengthDelimited());
        double lat = 0, lng = 0;
        while (!g.done()) {
          uint32_t gf, gw;
          g.tag(gf, gw);
          if (gf == 1 && gw == kFixed64) lat = asDouble(g.fixed64());
          else if (gf == 2 && gw == kFixed64) lng = asDouble(g.fixed64());
          else g.skip(gw);
        }
        out = {{"geoPointValue", {{"latitude", lat}, {"longitude", lng}}}};
        break;
      }
      case 9: {
        expectWire(w, kLen);
        Reader a(r.lengthDelimited());
        json values = json::array();
        while (!a.done()) {
          uint32_t af, aw;
          a.tag(af, aw);
          if (af == 1 && aw == kLen) values.push_back(decodeValue(a.lengthDelimited(), depth + 1));
          else a.skip(aw);
        }
        out = {{"arrayValue", {{"values", values}}}};
        break;
      }
      case 6: {
        expectWire(w, kLen);
        Reader m(r.lengthDelimited());
        json fields = json::object();
        while (!m.done()) {
          uint32_t mf, mw;
          m.tag(mf, mw);
          if (mf == 1 && mw == kLen) decodeMapEntry(m.lengthDelimited(), fields, depth + 1);
          else m.skip(mw);
        }
        out = {{"mapValue", {{"fields", fields}}}};
        break;
      }
      default: r.skip(w);
    }
  }
  return out;
}

json decodeDocument(std::string_view data) {
  Reader r(data);
  json doc = {{"name", ""}, {"fields", json::object()}};
  while (!r.done()) {
    uint32_t f, w;
    r.tag(f, w);
    if (f == 1 && w == kLen) doc["name"] = std::string(r.lengthDelimited());
    else if (f == 2 && w == kLen) decodeMapEntry(r.lengthDelimited(), doc["fields"], 0);
    else if (f == 3 && w == kLen) doc["createTime"] = decodeTimestamp(r.lengthDelimited());
    else if (f == 4 && w == kLen) doc["updateTime"] = decodeTimestamp(r.lengthDelimited());
    else r.skip(w);
  }
  return doc;
}

} // namespace

json decodeDocumentEventData(const std::string& bytes) {
  Reader r(bytes);
  json event = json::object();
  while (!r.done()) {
    uint32_t f, w;
    r.tag(f, w);
    if (f == 1 && w == kLen) event["value"] = decodeDocument(r.lengthDelimited());
    else if (f == 2 && w == kLen) event["oldValue"] = decodeDocument(r.lengthDelimited());
    else r.skip(w);  // update_mask (3) is not needed
  }
  return event;
}

} // namespace vt::firestore_event
