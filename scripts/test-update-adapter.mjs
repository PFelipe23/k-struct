// Run only with freshly built packages on an isolated CI machine.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

if (process.env.CI !== "true")
  throw new Error("Este teste exige um runner CI isolado.");
const windows = process.platform === "win32";
const directory = resolve(
  "src-tauri/target/release/bundle",
  windows ? "nsis" : "appimage",
);
const packages = readdirSync(directory).filter((name) =>
  name.endsWith(windows ? "-setup.exe" : ".AppImage"),
);
if (packages.length !== 1)
  throw new Error("Esperado exatamente um pacote KStruct do build atual.");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const result = spawnSync(
  "cargo",
  [
    "test",
    "--locked",
    "--manifest-path",
    "crates/openstruct-distribution/Cargo.toml",
    "native_adapter_real_package",
    "--",
    "--ignored",
    "--test-threads=1",
  ],
  {
    stdio: "inherit",
    timeout: 600_000,
    env: {
      ...process.env,
      OPENSTRUCT_NATIVE_SANDBOX: "1",
      OPENSTRUCT_TEST_PACKAGE: resolve(directory, packages[0]),
      OPENSTRUCT_TEST_VERSION: version,
      APPIMAGE_EXTRACT_AND_RUN: "1",
    },
  },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
