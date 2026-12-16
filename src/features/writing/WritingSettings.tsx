import {
  Button,
  Switch,
  UiDialog,
  UiDialogTitle,
  UiSelect,
  type UiSelectOption,
} from "@research-assistant/workbench-sdk/ui";
import { WritingInstructionSettings } from "./agent/WritingInstructionSettings";
import { Bot, Code2, FileCog, Keyboard } from "lucide-react";
import { useMemo, useState } from "react";
import type { LatexEngine, LatexToolchainInfo, ManuscriptFile } from "../../domain/writing/index";
import type { EditorPreferences } from "./editor/editorPreferences";

interface WritingSettingsProps {
  readonly manuscriptId: string;
  readonly initialTab: "editor" | "compiler";
  readonly preferences: EditorPreferences;
  readonly onPreferencesChange: (change: Partial<EditorPreferences>) => void;
  readonly files: readonly ManuscriptFile[];
  readonly rootPath: string | undefined;
  readonly onRootChange: (path: string) => void;
  readonly engine: LatexEngine;
  readonly onEngineChange: (engine: LatexEngine) => void;
  readonly toolchain: LatexToolchainInfo | undefined;
  readonly isCompiling: boolean;
  readonly autoCompile: boolean;
  readonly onAutoCompileChange: (value: boolean) => void;
  readonly onClose: () => void;
}

const FONT_SIZE_OPTIONS: readonly UiSelectOption<string>[] = [12, 14, 16, 18, 20].map((size) => ({
  value: String(size),
  label: `${size} px`,
}));

const TAB_SIZE_OPTIONS: readonly UiSelectOption<string>[] = [
  { value: "2", label: "2 个空格" },
  { value: "4", label: "4 个空格" },
];

const ENGINE_LABELS: Record<LatexEngine, string> = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
};

const SETTINGS_TABS = [
  { id: "editor", label: "编辑器", icon: Code2 },
  { id: "compiler", label: "编译器", icon: FileCog },
  { id: "agent", label: "Agent", icon: Bot },
  { id: "shortcuts", label: "快捷键", icon: Keyboard },
] as const;

export function WritingSettings(props: WritingSettingsProps): React.JSX.Element {
  const [tab, setTab] = useState<string>(props.initialTab);
  const rootOptions = useMemo<readonly UiSelectOption<string>[]>(
    () => props.files
      .filter((file) => file.kind === "tex")
      .map((file) => ({ value: file.relativePath, label: file.relativePath })),
    [props.files],
  );
  const engineOptions = useMemo<readonly UiSelectOption<LatexEngine>[]>(
    () => (["pdflatex", "xelatex", "lualatex"] as const).map((engine) => ({
      value: engine,
      label: ENGINE_LABELS[engine],
      disabled: !props.toolchain?.supportedEngines.includes(engine),
    })),
    [props.toolchain],
  );

  return (
    <UiDialog
      open
      onOpenChange={(open) => { if (!open) props.onClose(); }}
      size="lg"
      closeLabel="关闭写作设置"
      className="writing-settings"
      aria-labelledby="writing-settings-title"
    >
      <header className="writing-settings-header">
        <UiDialogTitle id="writing-settings-title">写作设置</UiDialogTitle>
      </header>
      <div className="writing-settings-body">
        <nav className="writing-settings-nav" aria-label="设置分类">
          {SETTINGS_TABS.map((item) => (
            <Button
              key={item.id}
              variant={tab === item.id ? "secondary" : "ghost"}
              className="writing-settings-nav-item"
              aria-pressed={tab === item.id}
              onClick={() => setTab(item.id)}
              type="button"
            >
              <item.icon size={16} aria-hidden="true" />
              <span>{item.label}</span>
            </Button>
          ))}
        </nav>
        <section
          className="writing-settings-content"
          aria-label={tab === "editor" ? "编辑器设置" : tab === "compiler" ? "编译器设置" : tab === "agent" ? "Agent 设置" : "快捷键说明"}
        >
          {tab === "editor" && (
            <>
              <div className="writing-settings-heading">
                <h3>源码编辑</h3>
                <p>调整阅读和输入习惯，设置会保留在当前设备。</p>
              </div>
              <div className="writing-settings-group">
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>字号</strong>
                    <small>只影响编辑器显示，不改变论文排版。</small>
                  </div>
                  <UiSelect
                    label="编辑器字号"
                    size="sm"
                    placement="bottom-end"
                    value={String(props.preferences.fontSize)}
                    options={FONT_SIZE_OPTIONS}
                    onValueChange={(value) => props.onPreferencesChange({ fontSize: Number(value) })}
                  />
                </div>
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>自动换行</strong>
                    <small>长段落在编辑器宽度内折行。</small>
                  </div>
                  <Switch
                    aria-label="自动换行"
                    checked={props.preferences.lineWrapping}
                    onCheckedChange={(checked) => props.onPreferencesChange({ lineWrapping: checked })}
                  />
                </div>
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>显示行号</strong>
                    <small>在源码左侧显示行号。</small>
                  </div>
                  <Switch
                    aria-label="显示行号"
                    checked={props.preferences.showLineNumbers}
                    onCheckedChange={(checked) => props.onPreferencesChange({ showLineNumbers: checked })}
                  />
                </div>
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>缩进宽度</strong>
                    <small>按 Tab 时使用空格缩进。</small>
                  </div>
                  <UiSelect
                    label="缩进宽度"
                    size="sm"
                    placement="bottom-end"
                    value={String(props.preferences.tabSize)}
                    options={TAB_SIZE_OPTIONS}
                    onValueChange={(value) => props.onPreferencesChange({ tabSize: Number(value) })}
                  />
                </div>
              </div>
            </>
          )}
          {tab === "compiler" && (
            <>
              <div className="writing-settings-heading">
                <h3>编译设置</h3>
                <p>使用当前设备已有的 LaTeX 环境生成 PDF。</p>
              </div>
              <div className="writing-settings-group">
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>主文档</strong>
                    <small>从这个文件开始编译整个稿件。</small>
                  </div>
                  <UiSelect
                    label="主文档"
                    size="sm"
                    placement="bottom-end"
                    disabled={props.isCompiling || rootOptions.length === 0}
                    value={props.rootPath ?? undefined}
                    placeholder="选择主文档"
                    options={rootOptions}
                    onValueChange={props.onRootChange}
                  />
                </div>
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>编译器</strong>
                    <small>仅可选择本机可用的引擎。</small>
                  </div>
                  <UiSelect
                    label="LaTeX engine"
                    size="sm"
                    placement="bottom-end"
                    disabled={props.isCompiling || !props.toolchain?.available}
                    value={props.engine}
                    options={engineOptions}
                    onValueChange={props.onEngineChange}
                  />
                </div>
                <div className="writing-setting-row">
                  <div className="writing-setting-copy">
                    <strong>自动编译</strong>
                    <small>修改保存成功后自动重新编译。</small>
                  </div>
                  <Switch
                    aria-label="自动编译"
                    checked={props.autoCompile}
                    onCheckedChange={props.onAutoCompileChange}
                  />
                </div>
              </div>
              <div className="writing-setting-note" role="status">
                {props.toolchain === undefined
                  ? "正在检测编译环境…"
                  : props.toolchain.available
                    ? "本机 LaTeX 环境已就绪。"
                    : "编译环境不可用。请在桌面版中使用已安装的 TeX Live、MacTeX 或 MiKTeX。源码编辑和保存仍可使用。"}
              </div>
            </>
          )}
          {tab === "agent" && <WritingInstructionSettings manuscriptId={props.manuscriptId} />}
          {tab === "shortcuts" && (
            <>
              <div className="writing-settings-heading">
                <h3>常用快捷键</h3>
                <p>Mac 使用 Cmd，Windows / Linux 使用 Ctrl；大小写转换始终使用 Ctrl。</p>
              </div>
              <dl className="writing-shortcut-list">
                {[
                  ["接受补全", "Tab / Enter"], ["查找替换", "Cmd/Ctrl + F"], ["保存并编译", "Cmd/Ctrl + S 或 Cmd/Ctrl + Enter"],
                  ["粗体 / 斜体", "Cmd/Ctrl + B / I"], ["删除当前行", "Cmd/Ctrl + D"], ["复制选区或行", "Cmd/Ctrl + Shift + D"],
                  ["跳转行号", "Cmd/Ctrl + Shift + L"], ["大写 / 小写", "Ctrl + U / Ctrl + Shift + U"], ["命令面板", "Cmd/Ctrl + Shift + P"],
                ].map(([label, keys]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd><kbd>{keys}</kbd></dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </section>
      </div>
    </UiDialog>
  );
}
