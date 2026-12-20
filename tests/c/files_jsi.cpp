// The files object of packages/xtrjs/cpp/xtr_files_jsi.cpp in Hermes on the Mac (tests/store-files.test.ts):
//   files_jsi <script.js> <dir | -> [first sequence number]
// runs the script with globalThis.files = the object (null with "-": a process without a folder) and print(…).
// Built with -DXTR_FILES_TEST_HOOKS: the third argument numbers the first write (tickets above 2^32).
#include <hermes/hermes.h>
#include <jsi/jsi.h>

#include <cstdlib>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

#include "xtr_files.h"
#include "xtr_files_jsi.h"

using namespace facebook;

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  std::ifstream f(argv[1]);
  std::stringstream ss;
  ss << f.rdbuf();
  if (std::string(argv[2]) != "-") xtr::files::configure({argv[2], nullptr});
  if (argc > 3) xtr_files_test_seq(std::strtoull(argv[3], nullptr, 10));
  auto rt = facebook::hermes::makeHermesRuntime();
  rt->global().setProperty(
      *rt, "print",
      jsi::Function::createFromHostFunction(
          *rt, jsi::PropNameID::forAscii(*rt, "print"), 1,
          [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
            for (size_t i = 0; i < n; i++) std::cout << (i ? " " : "") << a[i].toString(r).utf8(r);
            std::cout << "\n";
            return jsi::Value::undefined();
          }));
  rt->global().setProperty(*rt, "files", xtr::files::object(*rt));
  try {
    rt->evaluateJavaScript(std::make_shared<jsi::StringBuffer>(ss.str()), argv[1]);
  } catch (jsi::JSIException &e) {
    std::cout << "JSError: " << e.what() << "\n";
    return 1;
  }
  return 0;
}
