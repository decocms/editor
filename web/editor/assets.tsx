// Assets: the site's files in Studio's storage (https://assets.decocms.com/<site>/… for v8 sites). A gallery with
// upload (button or drop), search, copy URL and delete; and the picker that image fields open.
import { toast } from "sonner";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, Copy01, File06, SearchMd, Trash01, UploadCloud02 } from "@untitledui/icons";
import { SectionBody, SectionHeader } from "./ui/section";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export interface AssetStorage {
  id: string;
  name: string;
  publicUrlBase: string | null;
}
export interface Asset {
  key: string;
  size: number;
  lastModified: string | null;
  publicUrl: string;
}
export interface AssetPage {
  storage: AssetStorage | null;
  items: Asset[];
  next: string | null;
}

/** How the app reaches the site's assets (the Host gives one per transport). */
export interface AssetsApi {
  list(opts: { cursor?: string | null; search?: string | null }): Promise<AssetPage>;
  upload(file: File, replace?: string | null): Promise<{ key: string; publicUrl: string }>;
  remove(key: string): Promise<void>;
}

const Ctx = createContext<AssetsApi | null>(null);
export const AssetsProvider = ({ api, children }: { api: AssetsApi; children: ReactNode }) => <Ctx.Provider value={api}>{children}</Ctx.Provider>;
export const useAssets = () => useContext(Ctx);

export const ACCEPT = "image/*,video/mp4,video/webm,video/quicktime,audio/*,application/pdf,font/woff,font/woff2";
const isImage = (key: string) => /\.(png|jpe?g|gif|webp|avif|svg|ico)$/i.test(key);
const isVideo = (key: string) => /\.(mp4|webm|mov)$/i.test(key);
const fileName = (key: string) => key.split("/").pop()!.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, "");
const sizeOf = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function useAssetList(api: AssetsApi, search: string) {
  const [state, setState] = useState<{ page: AssetPage | null; loading: boolean; error: string | null }>({ page: null, loading: true, error: null });
  const load = useCallback(
    async (cursor: string | null) => {
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const p = await api.list({ cursor, search: search.trim() || null });
        setState((s) => ({ loading: false, error: null, page: cursor && s.page ? { ...p, items: [...s.page.items, ...p.items] } : p }));
      } catch (e) {
        setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
      }
    },
    [api, search],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(null), search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load]);
  return { ...state, load };
}

function Gallery({ api, onPick, compact }: { api: AssetsApi; onPick?(a: Asset): void; compact?: boolean }) {
  const [search, setSearch] = useState("");
  const list = useAssetList(api, search);
  const [uploading, setUploading] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Asset | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    setUploading(arr.map((f) => f.name));
    const failed: string[] = [];
    let last: { key: string; publicUrl: string } | null = null;
    for (const f of arr) {
      try {
        last = await api.upload(f);
      } catch (e) {
        failed.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setUploading([]);
    if (failed.length) toast.error(failed.length === 1 ? "Could not upload the file" : `Could not upload ${failed.length} files`, { description: failed.join(" · ") });
    await list.load(null);
    if (onPick && last && arr.length === 1 && !failed.length) onPick({ key: last.key, publicUrl: last.publicUrl, size: arr[0]!.size, lastModified: null });
  };

  const pickFiles = () => input.current?.click();
  const uploadButton = (
    <Button size="sm" onClick={pickFiles} disabled={uploading.length > 0}>
      <UploadCloud02 size={14} /> {uploading.length ? `Uploading ${uploading.length}…` : "Upload"}
    </Button>
  );
  const header = !compact && <SectionHeader title={TITLE} description={DESCRIPTION} actions={list.page?.storage !== null && uploadButton} />;

  if (list.page && !list.page.storage)
    return (
      <>
        {header}
        <EmptyWithPrompt title="No asset storage" body="Link the project to its site in deco Studio to upload images." docs={[DOCS.assets]} task="Set up asset storage (images and files) for {site}: link the project to its site in deco Studio" />
      </>
    );

  return (
    <div
      className={cn("relative flex min-h-0 flex-1 flex-col", drag && "ring-2 ring-primary ring-inset")}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
      }}
    >
      {header}
      <div className={cn("flex items-center gap-2", compact ? "pb-3" : "border-b border-border px-4 py-2")}>
        <div className="relative flex-1">
          <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8" placeholder="Search files" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <input ref={input} type="file" multiple={!onPick} accept={ACCEPT} className="hidden" onChange={(e) => e.target.files && void upload(e.target.files)} />
        {compact && uploadButton}
      </div>
      {list.error && list.page && <p className={cn("text-sm text-destructive", compact ? "" : "px-4 pt-3")}>{list.error}</p>}
      <SectionBody
        className={cn(compact ? "max-h-[60vh]" : "p-4")}
        error={!list.page && list.error}
        errorTitle="Couldn't load files"
        onRetry={() => void list.load(null)}
        loading={!list.page && list.loading}
        skeleton={<GridSkeleton compact={compact} />}
        empty={
          list.page?.items.length === 0 &&
          (search ? (
            <Empty kind="results" title="No file matches." />
          ) : (
            <Empty kind="none" title="No files yet" body="Drop files here or use Upload." actions={[{ label: "Upload", primary: true, onClick: pickFiles, disabled: uploading.length > 0 }]} />
          ))
        }
      >
          <ul className={gridClass(compact)}>
            {list.page?.items.map((a) => (
              <li key={a.key} className={cn("group", CARD)}>
                <button type="button" className="block aspect-square w-full bg-muted" onClick={() => (onPick ? onPick(a) : window.open(a.publicUrl, "_blank", "noreferrer"))} title={onPick ? "Use this file" : "Open"}>
                  {isImage(a.key) ? (
                    <img src={a.publicUrl} alt="" loading="lazy" className="size-full object-contain" />
                  ) : isVideo(a.key) ? (
                    <video src={a.publicUrl} muted preload="metadata" className="size-full object-cover" />
                  ) : (
                    <File06 size={28} className="mx-auto text-muted-foreground" />
                  )}
                </button>
                <div className={CARD_FOOT}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium" title={fileName(a.key)}>
                      {fileName(a.key)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{sizeOf(a.size)}</p>
                  </div>
                  {!onPick && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Copy URL"
                        onClick={() => {
                          void navigator.clipboard.writeText(a.publicUrl);
                          setCopied(a.key);
                          setTimeout(() => setCopied(null), 1200);
                        }}
                      >
                        {copied === a.key ? <Check size={12} /> : <Copy01 size={12} />}
                      </Button>
                      <Button variant="ghost" size="icon-xs" aria-label="Delete" onClick={() => setConfirm(a)}>
                        <Trash01 size={12} />
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        {list.page?.next && (
          <Button variant="outline" size="sm" className="mt-4" disabled={list.loading} onClick={() => void list.load(list.page!.next)}>
            {list.loading ? "Loading…" : "Load more"}
          </Button>
        )}
      </SectionBody>
      <Dialog open={!!confirm} onOpenChange={(v) => !v && setConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete {confirm && fileName(confirm.key)}?</DialogTitle>
            <DialogDescription>The file is removed from storage right away, also from the live site. Pages that use its URL show a broken image. This can't be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                const a = confirm!;
                setConfirm(null);
                try {
                  await api.remove(a.key);
                } catch (e) {
                  toast.error("Could not delete the file", { description: e instanceof Error ? e.message : String(e) });
                }
                await list.load(null);
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AssetsView() {
  const api = useAssets();
  if (!api)
    return (
      <>
        <SectionHeader title={TITLE} description={DESCRIPTION} />
        <Empty kind="setup" title="No assets here" body="Assets are not available in this view." />
      </>
    );
  return <Gallery api={api} />;
}

/** The picker of image fields: choose a file of the site, or upload one. */
export function AssetPicker({ open, onOpenChange, onPick }: { open: boolean; onOpenChange(v: boolean): void; onPick(url: string): void }) {
  const api = useAssets();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Choose a file</DialogTitle>
          <DialogDescription>Files of this site. Uploading one uses it right away.</DialogDescription>
        </DialogHeader>
        {api && open && (
          <Gallery
            api={api}
            compact
            onPick={(a) => {
              onPick(a.publicUrl);
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const TITLE = "Assets";
const DESCRIPTION = "Images, videos and files of the site";

const gridClass = (compact?: boolean) => cn("grid gap-3", compact ? "grid-cols-3 sm:grid-cols-4" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5");
const CARD = "overflow-hidden rounded-lg border border-border bg-card";
const CARD_FOOT = "flex items-center gap-1 px-2 py-1.5";

/** The loading grid: the gallery's cards, a square preview over the name and size. */
function GridSkeleton({ compact }: { compact?: boolean }) {
  return (
    <ul className={gridClass(compact)}>
      {Array.from({ length: 10 }, (_, i) => (
        <li key={i} className={CARD}>
          <Skeleton className="aspect-square w-full rounded-none" />
          <div className={CARD_FOOT}>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-0.5">
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-2.5 w-8" />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Assets before the site opens: the gallery's header, search bar and loading grid. */
export function AssetsSkeleton() {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title={TITLE}
        description={DESCRIPTION}
        actions={
          <Button size="sm" disabled>
            <UploadCloud02 size={14} /> Upload
          </Button>
        }
      />
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <div className="relative flex-1">
          <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8" placeholder="Search files" disabled />
        </div>
      </div>
      <SectionBody className="p-4" loading skeleton={<GridSkeleton />} />
    </div>
  );
}
