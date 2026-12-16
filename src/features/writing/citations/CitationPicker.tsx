import {
  createStableCitationKey,
  type CitationCandidate,
  type CitationScope,
} from "../../../domain/writing/index";
import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Input,
  UiDialog,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
  UiSelect,
  type UiSelectOption,
} from "@research-assistant/workbench-sdk/ui";

interface CitationPickerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onInsert: (candidates: readonly CitationCandidate[]) => Promise<void>;
  readonly onSearch: (query: string, scope: CitationScope) => Promise<readonly CitationCandidate[]>;
}

const CITATION_SCOPE_OPTIONS: readonly UiSelectOption<CitationScope>[] = [
  { value: "project", label: "当前项目" },
  { value: "library", label: "文献库" },
];

export function CitationPicker(props: CitationPickerProps): React.JSX.Element | null {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<CitationScope>("library");
  const [results, setResults] = useState<readonly CitationCandidate[]>([]);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<"loading" | "ready" | "error" | "inserting">("loading");
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    if (!props.open) return;
    let active = true;
    const timeout = window.setTimeout(() => {
      setState("loading");
      setMessage(undefined);
      void props.onSearch(query, scope)
        .then((items) => {
          if (!active) return;
          setResults(items);
          setState("ready");
        })
        .catch((reason: unknown) => {
          if (!active) return;
          setMessage(errorMessage(reason));
          setState("error");
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [props.open, props.onSearch, query, scope]);

  useEffect(() => {
    if (props.open) { setSelectedIds(new Set()); setScope("library"); }
  }, [props.open]);

  const selected = useMemo(
    () => results.filter((candidate) => selectedIds.has(candidate.literatureItemId)),
    [results, selectedIds],
  );
  const occupied = useMemo(
    () => new Set(results.flatMap((candidate) => candidate.citationKey === undefined ? [] : [candidate.citationKey])),
    [results],
  );

  if (!props.open) return null;

  async function insert(): Promise<void> {
    if (selected.length === 0) return;
    setState("inserting");
    setMessage(undefined);
    try {
      await props.onInsert(selected);
      props.onClose();
    } catch (reason: unknown) {
      setMessage(errorMessage(reason));
      setState("error");
    }
  }

  function toggleSelection(id: string, checked: boolean): void {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <UiDialog
      open={props.open}
      onOpenChange={(open) => { if (!open && state !== "inserting") props.onClose(); }}
      size="lg"
      closeLabel="关闭引用选择器"
      hideOnInteractOutside={false}
      hideOnEscape={state !== "inserting"}
      className="citation-picker"
      aria-label="插入文献引用"
    >
      <UiDialogHeader className="citation-picker-header">
        <UiDialogTitle>插入文献引用</UiDialogTitle>
      </UiDialogHeader>
      <div className="citation-search-row">
        <Input
          aria-label="搜索引用"
          autoFocus
          disabled={state === "inserting"}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="标题、作者、年份或 citation key"
          value={query}
        />
        <UiSelect
          label="引用搜索范围"
          size="md"
          placement="bottom-end"
          disabled={state === "inserting"}
          value={scope}
          options={CITATION_SCOPE_OPTIONS}
          onValueChange={setScope}
        />
      </div>
      <div className="citation-results">
        {state === "loading" && <div className="citation-picker-state">正在检索文献…</div>}
        {state === "error" && <div className="citation-picker-state error" role="alert">{message}</div>}
        {state === "ready" && results.length === 0 && (
          <div className="citation-picker-state">没有匹配文献。可切换到全部文献或调整关键词。</div>
        )}
        {state !== "loading" && results.map((candidate) => {
          const key = candidate.citationKey ?? createStableCitationKey({
            importedKey: candidate.importedKey,
            firstAuthor: candidate.firstAuthor,
            ...(candidate.issuedYear === undefined ? {} : { issuedYear: candidate.issuedYear }),
            title: candidate.title,
          }, occupied);
          const isChecked = selectedIds.has(candidate.literatureItemId);
          return (
            <div
              className={isChecked ? "citation-result selected" : "citation-result"}
              key={candidate.literatureItemId}
              onClick={() => { if (state !== "inserting") toggleSelection(candidate.literatureItemId, !isChecked); }}
            >
              <Checkbox
                aria-label={`选择 ${candidate.title}`}
                checked={isChecked}
                disabled={state === "inserting"}
                onClick={(event) => event.stopPropagation()}
                onCheckedChange={(checked) => toggleSelection(candidate.literatureItemId, checked === true)}
              />
              <span className="citation-result-copy">
                <strong>{candidate.title}</strong>
                <small>{[candidate.firstAuthor, candidate.issuedYear, candidate.containerTitle].filter(Boolean).join(" · ")}</small>
                <em>{key}{candidate.hasPdf ? " · PDF" : ""}{candidate.hasEvidence ? " · 有证据" : ""}</em>
                {candidate.warnings.length > 0 && <mark>{candidate.warnings.join("、")}</mark>}
              </span>
            </div>
          );
        })}
      </div>
      <UiDialogFooter className="citation-picker-footer">
        <span className="citation-picker-summary">
          {selected.length === 0 ? "选择文献后自动加入稿件参考文献" : `将插入 \\cite{${selected.map((candidate) => candidate.citationKey ?? "…").join(",")}}`}
        </span>
        <Button variant="outline" size="sm" disabled={state === "inserting"} onClick={props.onClose} type="button">取消</Button>
        <Button variant="default" size="sm" disabled={selected.length === 0 || state === "inserting"} onClick={() => void insert()} type="button">
          {state === "inserting" ? "正在维护 BibTeX…" : "插入引用"}
        </Button>
      </UiDialogFooter>
    </UiDialog>
  );
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
