# DriftMD

個人用的 Markdown 編輯／閱讀工具。

- **開啟即渲染、直接編輯**：文件永遠以排版後的樣子顯示，點進去就能改，不需要切換編輯模式。輸入 `## `、`- `、`**粗體**` 等語法會立即轉成格式。
- **頁籤**：可同時開著多份文件，點頁籤切換；切換不會遺失未儲存的內容與復原紀錄，重新啟動後頁籤會還原。
- **深色模式**：外觀可選跟隨系統、淺色、深色。
- **自動儲存**：停止輸入約一秒後寫回原檔；切換文件、切換 workspace、關閉視窗前也會先存。沒有編輯過的檔案不會被改動。
- **Workspace**：可建立多個 workspace，每個 workspace 可加入多個資料夾；資料夾下的 `.md`／`.markdown` 會以樹狀列在左側，點一下切換文件。
- **改名時連結不斷**：文件或資料夾改名後，workspace 內所有指向它們的連結會自動改成新的位置，只動連結的路徑，文件其他內容不變；外部網址與程式碼裡的文字不會被改。開著的文件會跟著改名，未儲存的內容與復原紀錄都保留。
- **與外部變更同步**：資料夾內新增、刪除、改名檔案時樹會自動更新；開啟中的文件被其他程式修改時會自動重新載入，若你有未儲存的變更則會詢問要保留哪一版。
- **直接開啟 md 檔**：安裝後可用「開啟檔案」或雙擊 `.md` 以本工具開啟；工具已在執行時會在同一個視窗顯示。

完全在本機運作，不需要網路或帳號。

## 取得程式

這個 repo 只放原始碼，不提供安裝檔或免安裝版的下載，需要在自己的電腦上建置。目前只支援 64 位元 Windows。

### 事前準備

| 需要 | 說明 |
|---|---|
| [Node.js](https://nodejs.org/) | 建議目前的 LTS 版本，會一併安裝 `npm` |
| [Rust](https://rustup.rs/) | 用 rustup 安裝，需要 1.85 以上 |
| Microsoft C++ Build Tools | 安裝 [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 時勾選「使用 C++ 的桌面開發」。Rust 在 Windows 上編譯需要它 |
| WebView2 Runtime | Windows 11 已內建；Windows 10 若沒有，從[微軟網站](https://developer.microsoft.com/microsoft-edge/webview2/)安裝 |

### 建置安裝檔

```powershell
git clone https://github.com/snowmancc/DriftMD.git
cd DriftMD
npm install
npm run tauri build
```

第一次建置要編譯所有 Rust 套件，需要幾分鐘；打包用的工具（NSIS、WiX）會在這時自動下載，所以第一次需要網路。完成後在 `src-tauri/target/release/bundle/` 會有兩種安裝檔，擇一使用：

| 檔案 | 說明 |
|---|---|
| `nsis/DriftMD_<版本>_x64-setup.exe` | 安裝到目前使用者的帳號下，不需要系統管理員權限 |
| `msi/DriftMD_<版本>_x64_en-US.msi` | Windows Installer 套件 |

執行安裝檔即可。程式未簽章，Windows 可能出現 SmartScreen 提示，選「其他資訊」→「仍要執行」。之後要更新，重新 `git pull`、建置、再執行一次安裝檔，會直接覆蓋舊版，設定不受影響。

### 建置免安裝版

先完成上面的 `npm run tauri build`，再執行：

```powershell
npm run portable
```

會在 `src-tauri/target/release/bundle/portable/` 產生 `DriftMD_<版本>_x64-portable.zip`，解壓縮到可寫入的位置後直接執行 `DriftMD.exe`。細節見下方的[可攜版](#可攜版免安裝)。

## 使用

| 操作 | 方式 |
|---|---|
| 新增／切換／改名／刪除 workspace | 左上角的 workspace 名稱 |
| 查看版本號 | 點左上角的 workspace 名稱，選單最下方 |
| 加入資料夾 | 側欄底部「＋ 加入資料夾」 |
| 新增文件或資料夾 | 按左側資料夾右邊的 ＋（最上層資料夾一直顯示，裡面的資料夾滑鼠移上去才顯示），或在資料夾上按右鍵 →「新增文件」／「新增資料夾」，輸入名稱後按 Enter（Esc 取消）。剛建立、還沒有任何內容的空資料夾也會列在樹中 |
| 重新命名文件 | 在左側的文件上按右鍵 →「重新命名」，輸入新檔名後按 Enter（Esc 取消） |
| 刪除文件 | 在左側的文件上按右鍵 →「刪除」，確認後檔案會移到資源回收筒 |
| 重新命名資料夾 | 在左側的資料夾上按右鍵 →「重新命名」（加入 workspace 的資料夾本身不能在這裡改名） |
| 刪除資料夾 | 在左側的資料夾上按右鍵 →「刪除」，確認時會告訴你裡面有幾份文件；整個資料夾移到資源回收筒 |
| 移除資料夾 | 在最上層資料夾上按右鍵 →「從 workspace 移除」（不會刪除磁碟上的檔案） |
| 顯示／隱藏側欄 | `Ctrl+Shift+B` 或文件標題左側的按鈕 |
| 切換頁籤 | 點頁籤，或 `Ctrl+Tab`／`Ctrl+Shift+Tab` |
| 在檔案總管開啟資料夾 | 在左側的資料夾上按右鍵 →「在檔案總管中開啟」；在文件上按右鍵 →「在檔案總管中顯示」會開啟所在資料夾並選取該檔 |
| 左右兩組頁籤 | 在頁籤上按右鍵 →「移到右側」，或把頁籤拖到文件的右半邊，就會分成左右兩組，各有自己的頁籤列。頁籤可以在兩組之間拖曳，或用右鍵「移到左側／右側」。點哪一組，之後從左側樹選的文件就開在那一組。中間的分隔線可拖曳調整寬度（按兩下平分）。兩組的頁籤與分隔位置都會記住 |
| 同一份文件開在兩邊 | 頁籤右鍵 →「在右側也開啟」（或 `Ctrl+\`）。兩邊可以各自捲動到不同位置；在任一邊打字，另一邊立即同步，兩邊內容永遠一致，只存檔一次。復原（Ctrl+Z）只退回在該邊打的內容 |
| 比對左右文件的差異 | 分成兩組時按右側頁籤列的「比對」（或 `Ctrl+Shift+D`、頁籤右鍵 →「比對左右文件」）。兩邊目前顯示的文件會以 Markdown 原始內容逐行並排：修改的行標出不同的字、只有一邊有的行在另一邊留空。`F7`／`Shift+F7` 跳到下一處／上一處不同；比對中可以點頁籤換一份文件比。比對畫面是唯讀的，按 `Esc` 或「結束比對」回到編輯 |
| 合併回一組 | 頁籤右鍵 →「合併為一組」，或分成兩組時再按一次 `Ctrl+\`；關掉其中一組的最後一個頁籤也會回到一組 |
| 調整頁籤順序 | 用滑鼠左右拖曳頁籤，或 `Ctrl+Shift+PageUp`／`Ctrl+Shift+PageDown`（在同一組內移動） |
| 一次關閉多個頁籤 | 在頁籤上按右鍵 →「關閉其他分頁」「關閉右側分頁」（都只針對該組）、「關閉這一組的分頁」「關閉全部分頁」（未儲存的變更會先存檔） |
| 關閉頁籤 | 頁籤上的 ×、滑鼠中鍵，或 `Ctrl+W` |
| 連結到另一份文件 | 在左側的文件上按右鍵 →「複製連結」，貼到正在編輯的文件中（路徑相對於目前開啟的文件）。「複製路徑」則複製檔案在磁碟上的位置 |
| 開啟連結 | 按住 `Ctrl` 點連結：workspace 內的 Markdown 文件在頁籤開啟（`a.md#標題` 會捲到該標題），網址用系統瀏覽器開啟。單純點擊是編輯連結文字 |
| 切換內文寬度 | 側欄底部的 ↔ 按鈕（適中 900px → 寬 1200px → 全寬），視窗很寬時可減少兩側留白 |
| 切換外觀 | 側欄右下角的按鈕（跟隨系統 → 淺色 → 深色） |
| 立即儲存 | `Ctrl+S`（平常不需要） |
| 展開／縮小終端機小視窗 | 視窗右下角的按鈕，或 `` Ctrl+` `` |

樹狀列表會略過以 `.` 開頭的資料夾與 `node_modules`，也不顯示裡面有其他檔案、但沒有 Markdown 文件的資料夾；完全空的資料夾則會列出。

### Agent 小視窗

視窗右下角有一個終端機小視窗，預設縮小、不執行任何東西。展開後按「啟用 agent」，DriftMD 會為目前的 workspace 準備環境，並在小視窗中啟動你自己安裝的 [Claude Code](https://claude.com/claude-code)（需 2.1.314 以上，並已登入）。

- **環境放在 DriftMD 的設定資料夾**（`%APPDATA%\dev.driftmd.editor\agents\<workspace-id>\`），內含給 agent 的說明 `CLAUDE.md` 與權限設定 `agent-settings.json`。你的文件資料夾內不會新增任何檔案，其中既有的 `.claude` 設定也不會被載入。
- **agent 只能讀寫這個 workspace 的資料夾**，不能執行系統指令，不能修改自己的說明與權限設定，也不會帶入你帳號連接的外部服務。修改文件前 Claude Code 會先問你。
- **查網路**：一般 workspace 依 Claude Code 自己的規則：內建的常見文件網站直接讀取，其他網站與搜尋第一次會詢問，你選過「不再詢問」的之後就不再問。學習主題（見下方）的 agent 可以直接搜尋與讀取網頁，不逐次詢問，小視窗會標示「會自行查網路」。
- **資料夾增減或 workspace 改名後**，環境會自動更新；執行中的 agent 需重新啟動才會生效，小視窗會提示。
- **查到的資料會註明出處**：給 agent 的說明（`CLAUDE.md` 與通用 agent 的 `AGENTS.md` 都有）要求它把查詢到的資料寫進文件時註明來源：網路資料寫出標題、網址與查詢日期，workspace 內的文件用連結指向，並在文件最後的「資料來源」一節列出；查不到來源的內容要標明「未查證」，不得捏造。已啟用的環境會在下次啟動 agent 時更新。
- **想補充指示**：編輯環境目錄裡 `CLAUDE.md` 的「我的補充指示」一段，標記區段以外的內容不會被覆蓋。
- 「⋯」選單可改開**一般命令列**或**其他目錄**。這兩種不套用上述限制，小視窗會標示。
- 每個 workspace 各有一個工作階段；縮小或切換 workspace 時繼續執行，關閉 DriftMD 時結束。
- 啟用過之後再啟動，可以選「繼續上次對話」或「新對話」。
- **針對某一段發問**：在文件內文按右鍵，選「提交『標題』給 agent」。這段的標題與底下所有內容（到下一個同級或更高一級的標題為止），連同文件路徑，會貼進 agent 的輸入列但不送出；接著輸入你的問題再按 Enter。只想問其中幾句，就先選取那些文字再按右鍵，選「提交選取的內容給 agent」。agent 還沒啟動時，內容會等它啟動、可以輸入後再貼上。
- 第一次啟動時，Claude Code 會詢問是否信任環境目錄，那是它自己的一次性確認。

#### 通用 agent（AGENTS.md）

啟用時可以改選「通用 agent」，搭配任何會讀取 `AGENTS.md` 的 agent 程式（之後也能從「⋯」選單或啟動畫面的「更換 agent 類型…」切換）：

- 環境目錄裡產生的是 `AGENTS.md`，內容不針對特定程式：說明 DriftMD 與這個 workspace 的用途、agent 的任務、可以存取的目錄與檔案類型，以及必須遵守的限制。
- **範圍只寫在 `AGENTS.md` 裡，沒有任何機制強制執行。** agent 實際上能存取你的帳號能存取的任何位置，是否守住範圍取決於該程式是否讀取並遵守這份文件。小視窗會標示「範圍僅寫在 AGENTS.md，未強制」。請只搭配你信任的 agent，並保留該程式自己的核准或沙箱設定。
- 「啟動指令」填你平常在命令列啟動該 agent 的指令（例如 `codex`）。留空則只開啟命令列，由你自行輸入。指令以空白分隔參數，不支援含空白的引號參數。
- 沒有「繼續上次對話」：DriftMD 不知道其他程式的對話紀錄放在哪裡。需要的話把該程式的續接參數寫進啟動指令。
- 資料夾增減後 `AGENTS.md` 同樣會自動更新，執行中的 agent 需重新啟動。「我的補充指示」一段同樣不會被覆蓋。

Claude Code 模式的限制是由 Claude Code 依 DriftMD 產生的設定執行的。你在 agent 對話中自行輸入 `/add-dir` 可以擴大範圍，那是你自己的操作。

### 學習主題

新增 workspace 時可以選「學習主題」：寫下主題名稱、一句話的學習目標，選一種模式，DriftMD 會準備好主題資料夾，之後和 agent 一起一輪一輪把知識累積在裡面。

- **兩種模式，隨時可以切換**：精熟模式（準備考試、學會一項技能）裡 agent 是教練，負責考問、指出錯誤，概念筆記由你自己寫；探索模式（認識一個領域）裡 agent 是研究助理，負責蒐集資料、起草筆記，你負責閱讀、發問、修改。
- **主題資料夾的結構**：`主題地圖.md`（學習目標、模式、概念索引、待解問題）與 `來源/`、`概念/`、`學習日誌/`、`藍圖/`。選既有的資料夾時只補上缺少的，原有檔案不動。筆記的成熟度、撰寫者、上層概念、關係等寫在文件開頭的屬性（front matter）裡；屬性可以在文件上方「屬性」一欄直接編輯。
- **agent 依學習迴圈工作**：每一輪「定向 → 輸入 → 消化 → 檢驗 → 整合」，學習狀態都寫在檔案裡，換新對話也能接手。學習主題的 agent 可以直接搜尋與讀取網頁，不逐次詢問。
- **學習動作**：agent 小視窗上方有「開始一輪」「考考我／幫我蒐集」「收尾整合」「全貌圖」「影片轉筆記」；概念筆記的右鍵選單有「考我這個概念」「深入研究」「建立藍圖」，來源筆記有「整理成概念筆記」。學了一段還沒整合就要縮小小視窗、切換 workspace 或關閉 DriftMD 時，會提醒你先整合。
- **主題總覽**：各成熟度的概念數、概念清單（可篩選、排序）、待解問題、最近的學習日誌，都直接讀自檔案、隨檔案更新。
- **全貌圖**：把主題畫成概念樹與關係圖，節點顏色是成熟度；可以直接拖曳調整上層概念、拉線建立關係、新增子概念，調整都寫回筆記的屬性與主題地圖。
- **概念藍圖**：把一個概念拆成一步一步的互動圖解（藍圖文件放在 `藍圖/`），在 DriftMD 裡一步一步走、看圖上的元件亮起與流動，走完可以請 agent 考你。離開 DriftMD 就是一篇分步驟的普通文章。
- **YouTube 影片轉筆記**（所有 workspace 都能用）：在資料夾右鍵「從 YouTube 影片建立筆記…」貼上一支影片的網址，DriftMD 會連到 YouTube 取得字幕，寫成一份含完整逐字稿（每段附可點的時間戳記）的筆記，再請 agent 整理摘要與重點。沒有字幕的影片無法轉換。

### 可攜版（免安裝）

`npm run tauri build` 之後執行 `npm run portable`，會在 `src-tauri/target/release/bundle/portable/` 產生 `DriftMD_<版本>_x64-portable.zip`（步驟見[建置免安裝版](#建置免安裝版)）。解壓縮後直接執行 `DriftMD.exe`，不需要安裝。

- **設定存在 exe 旁邊**：只要 `DriftMD.exe` 同一層有名為 `driftmd-data` 的資料夾，所有設定（workspace 清單、介面狀態、agent 環境、WebView 的資料）都存在裡面，不寫入那台電腦的使用者設定資料夾。刪除或改名該資料夾，就回到一般模式。
- 整個資料夾要放在可寫入的位置（文件資料夾、隨身碟），不要放在 Program Files。
- 對方電腦需要 64 位元 Windows 與 WebView2 Runtime（Windows 11 內建）。
- workspace 登記的是資料夾的完整路徑。換到磁碟代號或路徑不同的電腦時，原本的資料夾會顯示「找不到」，需要重新加入。
- 可攜版不會註冊 `.md` 檔案關聯；程式未簽章，首次執行時 Windows 可能出現 SmartScreen 提示。
- agent 使用的是那台電腦上安裝的 agent 程式，DriftMD 不附帶。

### 儲存時的格式

存檔時 Markdown 由編輯器重新輸出，未修改的內容語意不變，但寫法可能被統一：清單符號用 `-`、分隔線用 `---`、表格欄位會補空白對齊。YAML front matter、CRLF 換行與 UTF-8 BOM 會原樣保留。

## 開發

需要的工具與[事前準備](#事前準備)相同。

```powershell
npm install
npm run tauri dev        # 啟動桌面應用（熱重載）
npm run tauri build      # 產生安裝檔：src-tauri/target/release/bundle/
```

### 測試

```powershell
npm test                                          # 前端單元測試（Vitest）
cargo test --manifest-path src-tauri/Cargo.toml   # Rust 單元測試
```

介面流程與端對端的測試腳本沒有放在這個 repo 裡。

`npm run dev` 後直接用瀏覽器開 <http://localhost:1420> 也能看到介面，此時使用的是假後端（`src/dev/mockBackend.ts`），方便調整畫面。

### 結構

```
src-tauri/src/
  config.rs     workspace 設定（workspaces.json）的讀寫與操作、設定資料夾的位置（含可攜版）
  tree.rs       掃描資料夾建立文件樹
  fsops.rs      檔案讀取、原子寫入、衝突偵測、存取範圍檢查
  watcher.rs    監看目前 workspace 的資料夾
  agent_env.rs  agent 環境：CLAUDE.md、權限設定、啟動參數
  pty.rs        終端機工作階段
  models.rs     設定與傳給前端的資料型別
  commands.rs   Tauri commands
  lib.rs        應用程式啟動、單一執行個體
src/
  components/   WorkspaceSwitcher、FileTree、TabBar、EditorPane、MarkdownEditor (Milkdown Crepe)、
                DiffView（左右比對）、TerminalDock
  state/        zustand store（store：workspace、文件與頁籤；terminal：終端機小視窗）
  lib/          api        呼叫後端
                autosave、document（front matter／換行）、paths
                split      左右兩組頁籤的排列
                tabs       頁籤順序
                mirror     同一份文件開在兩邊時的即時同步
                diff       逐行比對
                links      文件中的連結解析
                terminals、terminalSize   終端機畫面與小視窗大小
                theme、contentWidth       外觀與內文寬度設定
  dev/          mockBackend：瀏覽器直接開啟時的假後端
scripts/        portable.mjs：打包可攜版
```

設定檔位置：`%APPDATA%\dev.driftmd.editor\workspaces.json`（可用環境變數 `DRIFTMD_CONFIG_DIR` 改到其他資料夾）。

測試時可用環境變數 `DRIFTMD_AGENT_CMD` 把 agent 程式換成替身，不會用到你的帳號。

## 本版未包含

全文搜尋、在工具內搬移檔案（可請 agent 代為搬移）、學習主題的間隔複習、貼上圖片、匯出、自訂配色。
