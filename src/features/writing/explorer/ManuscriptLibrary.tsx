import {ManuscriptRowActions,type ManuscriptLibraryOperations} from "./ManuscriptRowActions";
import { Archive, ArrowDown, ArrowUp, FileText, FolderOpen, Plus, Search } from "lucide-react";
import {
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  Separator,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@research-assistant/workbench-sdk/ui";
import { ManuscriptDeleteDialog } from "./ManuscriptDeleteDialog";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Manuscript } from "../../../domain/writing/index";

interface ManuscriptLibraryProps {
  readonly operations?: ManuscriptLibraryOperations;
  readonly manuscripts: readonly Manuscript[];
  readonly isLoading: boolean;
  readonly onOpen: (id: string) => void;
  readonly onCreate: () => void;
  readonly onStatusChange: (manuscript: Manuscript) => void;
  readonly onDelete: (manuscript: Manuscript) => Promise<void>;
  readonly transferActions: ReactNode;
}

interface ManuscriptSort {
  readonly key: "updated" | "title";
  readonly ascending: boolean;
}

export function ManuscriptLibrary(props: ManuscriptLibraryProps): React.JSX.Element {
  const [filter, setFilter] = useState<"active" | "archived">("active");
  const [deleting, setDeleting] = useState<Manuscript>();
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ManuscriptSort>();
  const visible = useMemo(() => props.manuscripts
    .filter((item) => item.status === filter && item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => (sort?.key === "title" ? a.title.localeCompare(b.title) : a.updatedAt.localeCompare(b.updatedAt)) * (sort?.ascending ? 1 : -1)),
  [props.manuscripts, filter, query, sort]);
  function changeSort(next: "updated" | "title"): void {
    setSort((current) => current?.key !== next ? { key: next, ascending: true }
      : current.ascending ? { key: next, ascending: false } : undefined);
  }
  const SortIcon = sort?.ascending ? ArrowUp : ArrowDown;
  const activeCount = props.manuscripts.filter((item) => item.status === "active").length;
  const archivedCount = props.manuscripts.filter((item) => item.status === "archived").length;
  return (
    <div className="writing-library">
      {deleting && <ManuscriptDeleteDialog manuscript={deleting} onDelete={props.onDelete} returnFocus={deleteTrigger.current} onClose={() => setDeleting(undefined)} />}
      <aside aria-label="稿件分类">
        <h2>论文写作</h2>
        <nav className="writing-library-nav" aria-label="稿件筛选">
          <Button
            variant={filter === "active" ? "secondary" : "ghost"}
            className={filter === "active" ? "writing-library-nav-item active" : "writing-library-nav-item"}
            aria-pressed={filter === "active"}
            onClick={() => setFilter("active")}
            type="button"
          >
            <FolderOpen aria-hidden="true" />
            <span>我的稿件</span>
            <Badge variant={filter === "active" ? "default" : "secondary"} className="writing-library-count">{activeCount}</Badge>
          </Button>
          <Button
            variant={filter === "archived" ? "secondary" : "ghost"}
            className={filter === "archived" ? "writing-library-nav-item active" : "writing-library-nav-item"}
            aria-pressed={filter === "archived"}
            onClick={() => setFilter("archived")}
            type="button"
          >
            <Archive aria-hidden="true" />
            <span>已归档</span>
            <Badge variant={filter === "archived" ? "default" : "secondary"} className="writing-library-count">{archivedCount}</Badge>
          </Button>
        </nav>
        <Separator className="writing-library-separator" />
        <p>从一篇稿件开始，组织源码、引用和编译结果。</p>
      </aside>
      <main>
        <header>
          <div>
            <h1>{filter === "active" ? "我的稿件" : "已归档稿件"}</h1>
            <p>{filter === "active" ? "继续写作，或开始一篇新的论文。" : "归档保留全部源码与编译记录，可随时恢复。"}</p>
          </div>
          <Button onClick={props.onCreate} type="button">
            <Plus aria-hidden="true" />
            新建稿件
          </Button>
        </header>
        <div className="writing-library-tools">
          <div className="writing-library-search">
            <Search className="writing-library-search-icon" size={16} aria-hidden="true" />
            <Input
              className="writing-library-search-input"
              aria-label="搜索稿件"
              placeholder="搜索稿件标题…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="writing-library-transfer-actions">{props.transferActions}</div>
        </div>
        <div className="writing-project-table">
          <Table aria-label="稿件列表">
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={sort?.key === "title" ? sort.ascending ? "ascending" : "descending" : "none"}>
                  <Button variant="ghost" size="sm" className="writing-sort-button" onClick={() => changeSort("title")} type="button">
                    标题{sort?.key === "title" && <SortIcon size={14} />}
                  </Button>
                </TableHead>
                <TableHead aria-sort={sort?.key === "updated" ? sort.ascending ? "ascending" : "descending" : "none"}>
                  <Button variant="ghost" size="sm" className="writing-sort-button" onClick={() => changeSort("updated")} type="button">
                    最近修改{sort?.key === "updated" && <SortIcon size={14} />}
                  </Button>
                </TableHead>
                <TableHead aria-label="稿件操作" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <button className="writing-project-link" onClick={() => props.onOpen(item.id)} type="button">
                      <FileText size={17} aria-hidden="true" />
                      <span>{item.title}</span>
                    </button>
                  </TableCell>
                  <TableCell>
                    <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString("zh-CN")}</time>
                  </TableCell>
                  <TableCell>
                    <ManuscriptRowActions item={item} operations={props.operations} onStatusChange={() => props.onStatusChange(item)} onDelete={trigger => {deleteTrigger.current=trigger;setDeleting(item);}} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {visible.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  {query ? <Search aria-hidden="true" /> : filter === "archived" ? <Archive aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
                </EmptyMedia>
                <EmptyTitle>{props.isLoading ? "正在载入稿件…" : query ? "没有找到匹配稿件" : filter === "archived" ? "暂无已归档稿件" : "开始你的第一篇论文"}</EmptyTitle>
                <EmptyDescription>{query ? "试试其他标题关键词。" : "你可以新建稿件，也可以导入已有的 LaTeX 工程。"}</EmptyDescription>
              </EmptyHeader>
              {!props.isLoading && !query && filter === "active" && (
                <EmptyContent>
                  <Button onClick={props.onCreate}>
                    <Plus aria-hidden="true" />
                    新建稿件
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          )}
        </div>
      </main>
    </div>
  );
}
