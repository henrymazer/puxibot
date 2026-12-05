import { NavLink, Outlet } from "react-router-dom";
import { BookOpen, Brain, FolderOpen } from "lucide-react";
import { paths } from "../../lib/paths";
import { cn } from "../../lib/cn";
import { useWsId } from "../shell/hooks";

/** Biblioteca: a wiki e o drive do time, em duas abas. */
export function LibraryLayout() {
  const ws = useWsId();
  const tab = ({ isActive }: { isActive: boolean }) =>
    cn(
      "inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm",
      isActive ? "bg-primary-soft font-medium text-primary-text" : "text-muted hover:bg-surface-2 hover:text-ink",
    );
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <nav aria-label="Biblioteca" className="flex shrink-0 gap-1 border-b border-line bg-surface px-3 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 md:px-5">
        <NavLink to={paths.wiki(ws)} className={tab}>
          <BookOpen className="size-4" aria-hidden /> Wiki
        </NavLink>
        <NavLink to={paths.drive(ws)} className={tab}>
          <FolderOpen className="size-4" aria-hidden /> Drive
        </NavLink>
        <NavLink to={paths.memory(ws)} className={tab}>
          <Brain className="size-4" aria-hidden /> Memória
        </NavLink>
      </nav>
      <div className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}
