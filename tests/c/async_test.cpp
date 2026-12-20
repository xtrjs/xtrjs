// Async functions through the registry, on the host: the same thread dispatch as the JSI installer
// (packages/xtrjs/cpp/xtr_async.h: thread pool, tasks with copied arguments, console that goes back to the JS thread,
// Promise.all with the executor), with a fake JS thread (a queue drained by the main thread) instead of Hermes and the
// React Native CallInvoker.
//
//   async_test list                 "<name> <flags>" per function
//   async_test run [--throw k c]    reads calls from stdin, one per line: "<function> <arg> <arg>…"; launches them all at
//                                   once and, when they have finished, writes "<i> ok <value>", "<i> err <code> <message|(null)>"
//                                   or "<i> host <n> <class>" (exception n from the console), in call order.
//                                   Before that, one line "console|<method>|<arg>…" per console call, in the order of the JS
//                                   thread. With --throw k c, the k-th console call (1, 2…) throws a value of class c.
//   async_test many <n>             n calls to sum() at once; "many ok <n>" if all the results are correct
//   async_test timing <ms>          parallel() and series() with two waits of <ms>: "timing <parallel ms> <serial ms>"
//   async_test jsString <mode>        XtrHost.string_op of a task (stringInTask) called from a worker thread, with
//                                   "platform" (the platform function, without going to the JS thread), "js" (without it: the
//                                   JS thread does it) or "dead" (the runtime no longer exists): "jsString <code> <text> <js>"
//                                   (js: the operations the JS thread performed)
//   async_test teardown <mode>      destroys the runtime with tasks running, queued and waiting for the console (mode
//                                   "drop": the JS thread queue is released; "flag": only State::alive = false) and
//                                   joins the thread pool: "teardown delivered <n> joined"
//
// Arguments: f64:<16-digit hex> | i32:<n> | bool:<0|1> | arr:<ABI type>:<hex>,<hex>… (f64 values, converted to the
// element type) | rec:<arg>,<arg>… (the record fields, in order) | v:<nested> (driven by the parameter's
// XtrType: a number or boolean is the 16-digit hex of an f64; a string, "<hex unit>.<hex unit>…"; Array and Set,
// [x,y…]; Map, [k,v,k,v…]; record, {field,field…}). Values: the format of tests/console.test.ts (n:<hex>, b:0|1,
// a:<ctor>:n:…,n:…, r:{field=…}) and u for void; plus s16:<hex units with dots>, l[…], t[…] (Set) and m[k=>v,…].
#include <algorithm>
#include <cinttypes>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <deque>
#include <iostream>
#include <map>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "xtr_abi.h"
#include "xtr_async.h"

using namespace xtr;

namespace {

struct Rt {
  std::vector<std::string> consoleLog;
  int consoleCalls = 0;
  int throwAt = 0;
  int thrownClass = XTR_ERROR;
  std::map<uint64_t, uint32_t> thrown;  // per task, how many values its console threw
};

/** The fake JS thread: a queue drained by the main thread. Once closed, it drops what it had and what arrives. */
struct JsThread {
  std::mutex m;
  std::condition_variable cv;
  std::deque<std::function<void(Rt &)>> q;
  bool isOpen = true;

  void schedule(std::function<void(Rt &)> &&f) {
    std::unique_lock<std::mutex> l(m);
    if (!isOpen) return;  // f is destroyed without being called, as React Native does with no runtime
    q.push_back(std::move(f));
    cv.notify_all();
  }
  /** Runs whatever arrives until end() is true. */
  template <class F>
  void run(Rt &rt, F end) {
    for (;;) {
      std::function<void(Rt &)> f;
      {
        std::unique_lock<std::mutex> l(m);
        cv.wait_for(l, std::chrono::milliseconds(5), [&] { return !q.empty(); });
        if (q.empty()) {
          if (end()) return;
          continue;
        }
        f = std::move(q.front());
        q.pop_front();
      }
      f(rt);
    }
  }
  void close() {
    std::deque<std::function<void(Rt &)>> release;
    {
      std::lock_guard<std::mutex> l(m);
      isOpen = false;
      release.swap(q);
    }
  }
};

using Async = XtrAsync<Rt>;

const XtrFunction *lookup(const XtrRegistry *reg, const std::string &name) {
  for (uint32_t i = 0; i < reg->count; i++)
    if (name == reg->functions[i].name) return &reg->functions[i];
  std::fprintf(stderr, "no function %s\n", name.c_str());
  std::exit(3);
}

std::string num(double x) {
  if (std::isnan(x)) return "n:nan";
  uint64_t u;
  std::memcpy(&u, &x, sizeof u);
  char b[32];
  std::snprintf(b, sizeof b, "n:%016" PRIx64, u);
  return b;
}

double fromHex(const std::string &h) {
  uint64_t u = std::stoull(h, nullptr, 16);
  double x;
  std::memcpy(&x, &u, sizeof x);
  return x;
}

const char *ctor(uint8_t t) {
  switch (t) {
    case XTR_F64_ARRAY: return "Float64Array";
    case XTR_I32_ARRAY: return "Int32Array";
    case XTR_F32_ARRAY: return "Float32Array";
    case XTR_I8_ARRAY: return "Int8Array";
    case XTR_I16_ARRAY: return "Int16Array";
    case XTR_U8_ARRAY: return "Uint8Array";
    case XTR_U8_CLAMPED_ARRAY: return "Uint8ClampedArray";
    case XTR_U16_ARRAY: return "Uint16Array";
    case XTR_U32_ARRAY: return "Uint32Array";
    default: return "?";
  }
}

double element(uint8_t t, const void *p, size_t i) {
  switch (t) {
    case XTR_F64_ARRAY: return static_cast<const double *>(p)[i];
    case XTR_I32_ARRAY: return static_cast<const int32_t *>(p)[i];
    case XTR_F32_ARRAY: return static_cast<const float *>(p)[i];
    case XTR_I8_ARRAY: return static_cast<const int8_t *>(p)[i];
    case XTR_I16_ARRAY: return static_cast<const int16_t *>(p)[i];
    case XTR_U8_ARRAY: case XTR_U8_CLAMPED_ARRAY: return static_cast<const uint8_t *>(p)[i];
    case XTR_U16_ARRAY: return static_cast<const uint16_t *>(p)[i];
    case XTR_U32_ARRAY: return static_cast<const uint32_t *>(p)[i];
    default: return NAN;
  }
}

void putElement(uint8_t t, void *p, size_t i, double x) {
  switch (t) {
    case XTR_F64_ARRAY: static_cast<double *>(p)[i] = x; break;
    case XTR_I32_ARRAY: static_cast<int32_t *>(p)[i] = static_cast<int32_t>(x); break;
    case XTR_F32_ARRAY: static_cast<float *>(p)[i] = static_cast<float>(x); break;
    case XTR_I8_ARRAY: static_cast<int8_t *>(p)[i] = static_cast<int8_t>(x); break;
    case XTR_I16_ARRAY: static_cast<int16_t *>(p)[i] = static_cast<int16_t>(x); break;
    case XTR_U8_ARRAY: case XTR_U8_CLAMPED_ARRAY: static_cast<uint8_t *>(p)[i] = static_cast<uint8_t>(x); break;
    case XTR_U16_ARRAY: static_cast<uint16_t *>(p)[i] = static_cast<uint16_t>(x); break;
    case XTR_U32_ARRAY: static_cast<uint32_t *>(p)[i] = static_cast<uint32_t>(x); break;
    default: break;
  }
}

// In UTF-8 like Buffer.from(s, 'utf8') in Node (a lone surrogate is U+FFFD), in hexadecimal.
std::string text16(const XtrArray &a) {
  std::string s = "s:";
  const auto *u = static_cast<const uint16_t *>(a.ptr);
  char b[3];
  auto byte = [&](uint32_t x) {
    std::snprintf(b, sizeof b, "%02x", x & 0xff);
    s += b;
  };
  for (size_t k = 0; k < a.len; k++) {
    uint32_t c = u[k];
    if (c >= 0xd800 && c < 0xdc00 && k + 1 < a.len && u[k + 1] >= 0xdc00 && u[k + 1] < 0xe000) c = 0x10000 + ((c - 0xd800) << 10) + (u[++k] - 0xdc00);
    else if (c >= 0xd800 && c < 0xe000) c = 0xfffd;
    if (c < 0x80) byte(c);
    else if (c < 0x800) byte(0xc0 | (c >> 6)), byte(0x80 | (c & 0x3f));
    else if (c < 0x10000) byte(0xe0 | (c >> 12)), byte(0x80 | ((c >> 6) & 0x3f)), byte(0x80 | (c & 0x3f));
    else byte(0xf0 | (c >> 18)), byte(0x80 | ((c >> 12) & 0x3f)), byte(0x80 | ((c >> 6) & 0x3f)), byte(0x80 | (c & 0x3f));
  }
  return s;
}

std::string scalar(uint8_t t, const XtrValue &v) {
  switch (t) {
    case XTR_STRING16: return text16(v.array);
    case XTR_I32: return num(v.i32);
    case XTR_F64: return num(v.f64);
    case XTR_BOOL: return v.b ? "b:1" : "b:0";
    default: return "?";
  }
}

std::string record(const XtrRecordType *r, const XtrValue *fields) {
  std::string s = "r:{";
  for (uint32_t i = 0; i < r->count; i++) s += std::string(i ? "," : "") + r->field_names[i] + "=" + scalar(r->field_types[i], fields[i]);
  return s + "}";
}

std::string array(uint8_t t, const void *p, size_t n) {
  std::string s = std::string("a:") + ctor(t) + ":";
  for (size_t i = 0; i < n; i++) s += (i ? "," : "") + num(element(t, p, i));
  return s;
}

std::string consoleArg(const XtrLogArg &a) {
  if (a.type == XTR_STRING) {
    std::string s = "s:";
    const auto *p = static_cast<const uint8_t *>(a.value.array.ptr);
    char b[3];
    for (size_t i = 0; i < a.value.array.len; i++) {
      std::snprintf(b, sizeof b, "%02x", p[i]);
      s += b;
    }
    return s;
  }
  if (a.type == XTR_RECORD) return record(a.record, a.value.record);
  if (xtrElementBytes(a.type) != 0) return array(a.type, a.value.array.ptr, a.value.array.len);
  return scalar(a.type, a.value);
}

std::vector<std::string> partition(const std::string &s, char sep) {
  std::vector<std::string> out;
  std::stringstream ss(s);
  std::string x;
  while (std::getline(ss, x, sep)) out.push_back(x);
  return out;
}

void readScalar(const std::string &tok, uint8_t t, XtrValue &v) {
  const std::string val = tok.substr(tok.find(':') + 1);
  if (t == XTR_F64) v.f64 = fromHex(val);
  else if (t == XTR_I32) v.i32 = std::stoi(val);
  else v.b = val == "1";
}

/** A nested value in the v: format, in the task memory (what the installer's readValue does). */
void readNested(XtrMemory &mem, const XtrType *t, const char *&p, XtrValue &out) {
  switch (t->kind) {
    case XTR_F64:
    case XTR_I32:
    case XTR_BOOL: {
      const double x = fromHex(std::string(p, 16));
      p += 16;
      if (t->kind == XTR_F64) out.f64 = x;
      else if (t->kind == XTR_I32) out.i32 = static_cast<int32_t>(x);
      else out.b = x != 0;
      return;
    }
    case XTR_STRING16: {
      std::u16string &u = mem.texts.emplace_back();
      for (++p; *p != '"';) {
        char *end;
        u.push_back(static_cast<char16_t>(std::strtoul(p, &end, 16)));
        p = *end == '.' ? end + 1 : end;
      }
      ++p;
      out.array = {u.empty() ? nullptr : u.data(), u.size()};
      return;
    }
    case XTR_LIST:
    case XTR_SET:
    case XTR_MAP: {
      std::vector<XtrValue> xs;
      for (++p; *p != ']';) {
        if (*p == ',') ++p;
        const XtrType *et = t->kind == XTR_MAP && xs.size() % 2 == 1 ? t->value : t->elem;
        xs.emplace_back();
        readNested(mem, et, p, xs.back());
      }
      ++p;
      XtrValue *b = mem.block(xs.size());
      std::copy(xs.begin(), xs.end(), b);
      out.array = {b, t->kind == XTR_MAP ? xs.size() / 2 : xs.size()};
      return;
    }
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      XtrValue *b = mem.block(r->count);
      ++p;
      for (uint32_t i = 0; i < r->count; i++) {
        if (i) ++p;
        readNested(mem, &r->fields[i], p, b[i]);
      }
      ++p;
      out.record = b;
      return;
    }
    default:
      std::fprintf(stderr, "v: does not support kind %d\n", t->kind);
      std::exit(3);
  }
}

/** A nested value of the result, in the response format (what the installer's createValue does). */
std::string nested(const XtrValue &v, const XtrType *t) {
  const auto *xs = static_cast<const XtrValue *>(v.array.ptr);
  std::string s;
  switch (t->kind) {
    case XTR_STRING16: {
      s = "s16:";
      char b[8];
      for (size_t i = 0; i < v.array.len; i++) {
        std::snprintf(b, sizeof b, i ? ".%x" : "%x", static_cast<const uint16_t *>(v.array.ptr)[i]);
        s += b;
      }
      return s;
    }
    case XTR_LIST:
    case XTR_SET:
      s = t->kind == XTR_LIST ? "l[" : "t[";
      for (size_t i = 0; i < v.array.len; i++) s += (i ? "," : "") + nested(xs[i], t->elem);
      return s + "]";
    case XTR_MAP:
      s = "m[";
      for (size_t i = 0; i < v.array.len; i++) s += (i ? "," : "") + nested(xs[2 * i], t->elem) + "=>" + nested(xs[2 * i + 1], t->value);
      return s + "]";
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      s = "r:{";
      for (uint32_t i = 0; i < r->count; i++) s += std::string(i ? "," : "") + r->field_names[i] + "=" + nested(v.record[i], &r->fields[i]);
      return s + "}";
    }
    default:
      if (xtrElementBytes(t->kind) != 0) return array(t->kind, v.array.ptr, v.array.len);
      return scalar(t->kind, v);
  }
}

/** A task with the line's arguments (arrays copied into the task, as the installer does). */
std::shared_ptr<XtrTask> task(const XtrRegistry *reg, const std::string &line, uint64_t id) {
  auto toks = partition(line, ' ');
  const XtrFunction *f = lookup(reg, toks[0]);
  auto t = std::make_shared<XtrTask>(reg, f);
  t->id = id;
  t->in.resize(f->arity);
  for (uint32_t k = 0; k < f->arity; k++) {
    const std::string &tok = toks.at(k + 1);
    const uint8_t ty = f->params[k];
    if (tok.rfind("v:", 0) == 0) {
      const char *p = tok.c_str() + 2;
      readNested(t->mem, f->param_types[k], p, t->in[k]);
    } else if (const size_t e = xtrElementBytes(ty)) {
      const std::string list = tok.substr(tok.find(':', 4) + 1);
      auto vals = list.empty() ? std::vector<std::string>{} : partition(list, ',');
      std::vector<uint8_t> buf(vals.size() * e + 8);
      for (size_t i = 0; i < vals.size(); i++) putElement(ty, buf.data(), i, fromHex(vals[i]));
      t->copyArray(k, buf.data(), vals.size(), e);
    } else if (ty == XTR_RECORD) {
      const XtrRecordType *r = f->param_records[k];
      auto vals = partition(tok.substr(4), ',');
      t->in[k].record = t->mem.block(r->count);
      for (uint32_t i = 0; i < r->count; i++) readScalar(vals.at(i), r->field_types[i], t->in[k].record[i]);
    } else {
      readScalar(tok, ty, t->in[k]);
    }
  }
  if (f->ret == XTR_RECORD) t->out.record = t->mem.block(f->ret_record->count);
  return t;
}

/** The result of a finished task, on the JS thread (what the installer's complete() would do). */
std::string value(XtrTask &t) {
  if (const uint32_t n = XTR_HOST_THROWN(t.err.code); n != 0) return "host " + std::to_string(n) + " " + std::to_string(t.err.code & 0xff);
  if (t.err.code != XTR_OK) {
    std::string s = "err " + std::to_string(t.err.code) + " " + (t.err.message ? t.err.message : "(null)");
    if (t.err.code == XTR_PANIC) s = "err 1 panic";
    return s;
  }
  const XtrFunction *f = t.f;
  if (f->ret == XTR_VOID) return "ok u";
  if (f->ret_type != nullptr && (f->ret == XTR_RECORD || f->ret == XTR_STRING16 || f->ret >= XTR_LIST)) return "ok " + nested(t.out, f->ret_type);
  if (f->ret == XTR_RECORD) return "ok " + record(f->ret_record, t.out.record);
  if (xtrElementBytes(f->ret) != 0) return "ok " + array(f->ret, t.out.array.ptr, t.out.array.len);
  return "ok " + scalar(f->ret, t.out);
}

std::shared_ptr<Async::State> state(JsThread &js) {
  auto e = std::make_shared<Async::State>();
  e->schedule = [&js](Async::InJs &&f) { js.schedule(std::move(f)); };
  e->consoleLog = [](Rt &rt, const XtrTask &t, uint8_t method, const std::vector<XtrConsoleArg> &args) -> int32_t {
    static const char *M[] = {"log", "info", "warn", "error", "debug"};
    std::string l = std::string("console|") + M[method];
    for (const auto &a : args) l += "|" + consoleArg(a.arg);
    rt.consoleLog.push_back(l);
    if (++rt.consoleCalls == rt.throwAt) {
      const uint32_t n = ++rt.thrown[t.id];
      return XTR_HOST_THROW(n, rt.thrownClass);
    }
    return 0;
  };
  return e;
}

int run(const XtrRegistry *reg, int argc, char **argv) {
  Rt rt;
  if (argc >= 5 && std::string(argv[2]) == "--throw") {
    rt.throwAt = std::atoi(argv[3]);
    rt.thrownClass = std::atoi(argv[4]);
  }
  JsThread js;  // before the pool: what the threads schedule reaches a live queue until they finish
  XtrPool pool(4);
  reg->set_executor(pool.executor());
  auto e = state(js);
  std::vector<std::string> lines;
  for (std::string l; std::getline(std::cin, l);)
    if (!l.empty()) lines.push_back(l);
  std::vector<std::string> res(lines.size());
  size_t doneCount = 0;
  for (size_t i = 0; i < lines.size(); i++) {
    Async::launch(pool, e, task(reg, lines[i], i + 1), [&res, &doneCount, i](Rt &, XtrTask &t) {
      res[i] = value(t);
      doneCount++;
    });
  }
  js.run(rt, [&] { return doneCount == lines.size(); });
  for (const auto &l : rt.consoleLog) std::printf("%s\n", l.c_str());
  for (size_t i = 0; i < res.size(); i++) std::printf("%zu %s\n", i, res[i].c_str());
  return 0;
}

int many(const XtrRegistry *reg, int n) {
  Rt rt;
  JsThread js;  // before the pool: what the threads schedule reaches a live queue until they finish
  XtrPool pool(4);
  reg->set_executor(pool.executor());
  auto e = state(js);
  int doneCount = 0, good = 0;
  for (int i = 0; i < n; i++) {
    // sum([i, 0.5, …]) of length i % 50
    std::string l = "sum arr:4:";
    double expected = 0;
    for (int k = 0; k < i % 50; k++) {
      const double x = k == 0 ? i : 0.5;
      expected += x;
      l += (k ? "," : "") + num(x).substr(2);
    }
    Async::launch(pool, e, task(reg, l, i + 1), [&, expected](Rt &, XtrTask &t) {
      doneCount++;
      if (t.err.code == XTR_OK && t.out.f64 == expected) good++;
    });
  }
  js.run(rt, [&] { return doneCount == n; });
  std::printf("many %s %d\n", good == n ? "ok" : "wrong", good);
  return 0;
}

int timing(const XtrRegistry *reg, const std::string &ms) {
  Rt rt;
  JsThread js;  // before the pool: what the threads schedule reaches a live queue until they finish
  XtrPool pool(4);
  reg->set_executor(pool.executor());
  auto e = state(js);
  const std::string arr = "arr:4:" + num(1).substr(2) + "," + num(2).substr(2) + "," + num(3).substr(2) + "," + num(4).substr(2);
  std::vector<double> timings;
  for (const char *fn : {"parallel", "series"}) {
    bool finished = false;
    std::string r;
    const auto t0 = std::chrono::steady_clock::now();
    Async::launch(pool, e, task(reg, std::string(fn) + " " + arr + " f64:" + num(std::stod(ms)).substr(2), 1), [&](Rt &, XtrTask &t) {
      r = value(t);
      finished = true;
    });
    js.run(rt, [&] { return finished; });
    timings.push_back(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
    std::printf("%s %s\n", fn, r.c_str());
  }
  std::printf("timing %.0f %.0f\n", timings[0], timings[1]);
  return 0;
}

int teardown(const XtrRegistry *reg, const std::string &mode) {
  Rt rt;
  int deliveredOnes = 0;
  {
    JsThread js;  // before the pool (see run)
    XtrPool pool(2);
    reg->set_executor(pool.executor());
    auto e = state(js);
    const auto ms = [](double x) { return " f64:" + num(x).substr(2); };
    // 2 threads: two running tasks waiting for the console (the JS thread does not serve it), and more queued behind.
    std::vector<std::string> ls = {"speaksLate" + ms(5), "speaksLate" + ms(5), "sleepFor" + ms(30), "sum arr:4:", "speaks i32:3", "parallel arr:4:" + ms(10)};
    for (size_t i = 0; i < ls.size(); i++) {
      Async::launch(pool, e, task(reg, ls[i], i + 1), [&deliveredOnes](Rt &, XtrTask &) { deliveredOnes++; });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(60));  // the first two are already waiting for the console
    // The runtime is destroyed: RuntimeLifetime sets alive = false; React Native drops what was scheduled ("drop") or not ("flag").
    e->alive.store(false);
    if (mode == "drop") js.close();
    e.reset();
    // The pool finishes when the tasks finish: if any were left waiting for the console, this would not return.
  }
  std::printf("teardown delivered %d joined\n", deliveredOnes);
  return 0;
}

int32_t fakePlatformString(uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sinkFn) {
  std::u16string r = u"P" + std::u16string(1, char16_t(u'0' + op)) + std::u16string(1, char16_t(u'0' + arg));
  r.append(reinterpret_cast<const char16_t *>(text), len);
  sinkFn(sink, false, r.data(), r.size());
  return 0;
}

int jsString(const std::string &mode) {
  Rt rt;
  JsThread js;
  auto e = state(js);
  int inJs = 0;
  e->jsString = [&inJs](Rt &, uint8_t op, const std::u16string &t, int32_t arg, std::u16string *out) -> int32_t {
    inJs++;
    *out = u"J" + std::u16string(1, char16_t(u'0' + op)) + std::u16string(1, char16_t(u'0' + arg)) + t;
    return 0;
  };
  if (mode == "platform") e->platformString = fakePlatformString;
  if (mode == "dead") e->alive.store(false);
  Async::HostTask h{{nullptr, nullptr, nullptr, nullptr}, e, nullptr};
  std::atomic<bool> finished{false};
  int32_t code = -1;
  std::u16string res;
  std::thread work([&] {
    const std::u16string text = u"ñx";
    XtrSink sink = [](void *s, bool, const void *data, size_t n) {
      const auto *u = static_cast<const char16_t *>(data);
      static_cast<std::u16string *>(s)->append(u, u + n);
    };
    code = Async::stringInTask(&h, XTR_STRING_NORMALIZE, reinterpret_cast<const uint16_t *>(text.data()), text.size(), 1, &res, sink);
    finished.store(true);
  });
  js.run(rt, [&] { return finished.load(); });
  work.join();
  std::string utf8;
  for (char16_t c : res) utf8 += c < 0x80 ? std::string(1, char(c)) : std::string("<") + std::to_string(int(c)) + ">";
  std::printf("jsString %d %s %d\n", code, utf8.empty() ? "-" : utf8.c_str(), inJs);
  return 0;
}

}  // namespace

int main(int argc, char **argv) {
  const XtrRegistry *reg = xtr_registry();
  if (reg == nullptr || reg->abi_version != XTR_ABI_VERSION) return 5;
  const std::string mode = argc > 1 ? argv[1] : "";
  if (mode == "list") {
    for (uint32_t i = 0; i < reg->count; i++) std::printf("%s %d\n", reg->functions[i].name, reg->functions[i].flags);
    return 0;
  }
  if (mode == "run") return run(reg, argc, argv);
  if (mode == "many" && argc > 2) return many(reg, std::atoi(argv[2]));
  if (mode == "timing" && argc > 2) return timing(reg, argv[2]);
  if (mode == "teardown" && argc > 2) return teardown(reg, argv[2]);
  if (mode == "jsString" && argc > 2) return jsString(argv[2]);
  return 2;
}
