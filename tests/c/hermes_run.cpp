// Runs a script in Hermes (the macOS hermesvm.framework from the React Native cache; see tests/hermes.ts) and
// writes to stdout what the script passes to print(…), one argument after another separated by a space.
#include <hermes/hermes.h>
#include <jsi/jsi.h>

#include <fstream>
#include <iostream>
#include <sstream>

using namespace facebook;

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  std::ifstream f(argv[1]);
  std::stringstream ss;
  ss << f.rdbuf();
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
  try {
    rt->evaluateJavaScript(std::make_shared<jsi::StringBuffer>(ss.str()), argv[1]);
  } catch (jsi::JSIException &e) {
    std::cout << "JSError: " << e.what() << "\n";
    return 1;
  }
  return 0;
}
