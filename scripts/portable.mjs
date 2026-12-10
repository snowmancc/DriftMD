// Packs the release build as a portable copy: the program with an (almost)
// empty data folder beside it, which is what makes it keep its settings there.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const release = join(root, "src-tauri", "target", "release");
const exe = join(release, "driftmd.exe");
if (!existsSync(exe)) {
  console.error("找不到正式版執行檔，請先執行 npm run tauri build");
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const out = join(release, "bundle", "portable");
const folder = join(out, "DriftMD-portable");
const zip = join(out, `DriftMD_${version}_x64-portable.zip`);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(folder, "driftmd-data"), { recursive: true });
copyFileSync(exe, join(folder, "DriftMD.exe"));
writeFileSync(
  join(folder, "driftmd-data", "README.txt"),
  [
    "DriftMD 可攜版的資料夾。",
    "",
    "只要這個名為 driftmd-data 的資料夾和 DriftMD.exe 放在同一層，",
    "DriftMD 就會把所有設定存在這裡（workspace 清單、介面狀態、agent 環境），",
    "不會寫入這台電腦的使用者設定資料夾。",
    "",
    "刪除或改名這個資料夾，DriftMD 就會改用這台電腦的使用者設定資料夾。",
    "",
  ].join("\r\n"),
);
writeFileSync(
  join(folder, "README.txt"),
  [
    "DriftMD 可攜版",
    "",
    "直接執行 DriftMD.exe，不需要安裝。",
    "請把整個資料夾放在可以寫入的位置（例如文件資料夾或隨身碟），",
    "不要放在 Program Files 之類需要系統管理員權限的地方。",
    "",
    "需要 64 位元 Windows 與 WebView2 Runtime（Windows 11 已內建）。",
    "設定存在旁邊的 driftmd-data 資料夾，搬移時請連同它一起搬。",
    "",
  ].join("\r\n"),
);
// Windows' own tar writes zip archives (-a picks the format from the name).
execFileSync(
  join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe"),
  ["-a", "-c", "-f", zip, "-C", out, "DriftMD-portable"],
  { stdio: "inherit" },
);
console.log(`${zip} (${(statSync(zip).size / 1048576).toFixed(2)} MiB)`);
