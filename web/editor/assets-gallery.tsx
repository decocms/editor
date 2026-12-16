// The Assets section: a port of Studio's v8 Assets gallery (apps/web/src/layouts/main-panel-tabs/assets-gallery.tsx,
// by Thais, #8531/#8543/#8562) on the editor's frame and design system. A masonry of the site's files with kind
// filters and search, a details panel (preview, facts, URL to copy, open, replace, delete), an in-place replace that
// keeps the URL (before/after, same format, proportion warning) and a floating upload bar that also takes drops.
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { SearchInput } from "@decocms/ui/components/search-input.tsx";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@decocms/ui/components/sheet.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { ToggleGroup, ToggleGroupItem } from "@decocms/ui/components/toggle-group.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertTriangle, Check, ChevronRight, Copy01, File02, LinkExternal01, Play, Plus, RefreshCcw01, Trash01, Upload01, XClose } from "@untitledui/icons";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { SectionBody, SectionHeader } from "./ui/section";
import type { Asset, AssetsApi } from "./assets";
import { useAssetList } from "./assets";
import {
  acceptFor,
  aspectRatioDiffers,
  assetColumnCount,
  assetKind,
  displayName,
  distributeIntoColumns,
  extensionTag,
  formatSize,
  previewUrl,
  sameFormat,
  type AssetKind,
  type Dimensions,
} from "./asset-utils";
import { limitLabel } from "../../src/asset-limits";

type KindFilter = "all" | AssetKind;
const KINDS: ReadonlyArray<{ id: KindFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "image", label: "Images" },
  { id: "video", label: "Videos" },
  { id: "document", label: "Documents" },
];

export const ASSETS_TITLE = "Assets";
export const ASSETS_DESCRIPTION = "Images, videos and files of the site";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The width of an element, measured before paint and on every resize (`-1` until measured). */
function useElementWidth(): [number, (el: HTMLDivElement | null) => void] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(-1);
  useLayoutEffect(() => {
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [width, setEl];
}

export function AssetsGallery({ api }: { api: AssetsApi }) {
  const [search, setSearch] = useState("");
  const list = useAssetList(api, search);
  const [kind, setKind] = useState<KindFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<Asset | null>(null);
  const [replacing, setReplacing] = useState<Asset | null>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [gridWidth, gridRef] = useElementWidth();

  // A failed refresh or "load more" keeps the files on screen and says so in a toast; the first load shows the error state.
  const hasPage = !!list.page;
  useEffect(() => {
    if (list.error && hasPage) toast.error("Couldn't load files", { description: list.error });
  }, [list.error, hasPage]);

  const handleFiles = async (files: FileList | File[] | null) => {
    const arr = Array.from(files ?? []);
    if (!arr.length) return;
    setUploading(arr.length);
    // Each file on its own so one failure doesn't discard the rest.
    const failures: string[] = [];
    for (const f of arr) {
      try {
        await api.upload(f);
      } catch (e) {
        failures.push(`${f.name}: ${errText(e)}`);
      }
    }
    setUploading(0);
    await list.load(null);
    if (failures.length) toast.error(failures.length === arr.length ? "Could not upload the files" : `Could not upload ${failures.length} of ${arr.length} files`, { description: failures.join(" · ") });
    else toast.success(arr.length === 1 ? "File uploaded" : `${arr.length} files uploaded`);
  };

  const items = list.page?.items ?? [];
  const visible = kind === "all" ? items : items.filter((i) => assetKind(i.key) === kind);
  const columns = distributeIntoColumns(visible, assetColumnCount(gridWidth));
  const selected = visible.find((i) => i.key === selectedKey) ?? null;
  const storage = list.page?.storage;
  const busy = uploading > 0;
  const pickFiles = () => fileInput.current?.click();

  const header = (
    <SectionHeader
      title={ASSETS_TITLE}
      description={storage ? `Storage: ${storage.name}` : ASSETS_DESCRIPTION}
      actions={
        storage !== null && (
          <>
            <ToggleGroup
              type="single"
              variant="segmented"
              size="sm"
              value={kind}
              aria-label="Filter by type"
              onValueChange={(v) => KINDS.some((k) => k.id === v) && setKind(v as KindFilter)}
            >
              {KINDS.map((k) => (
                <ToggleGroupItem key={k.id} value={k.id}>
                  {k.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <SearchInput value={search} onChange={setSearch} isSearching={!!list.page && list.loading && !!search} placeholder="Search files" className="w-56 shrink-0" />
          </>
        )
      }
    />
  );

  if (storage === null)
    return (
      <>
        {header}
        <EmptyWithPrompt title="No asset storage" body="Link the project to its site in deco Studio to upload images." docs={[DOCS.assets]} task="Set up asset storage (images and files) for {site}: link the project to its site in deco Studio" />
      </>
    );

  const empty =
    items.length === 0 ? (
      search.trim() ? (
        <Empty kind="results" title="No file matches." body="Try another search or load more files." />
      ) : (
        <Empty kind="none" title="No files yet" body="Drop files here or use Upload." actions={[{ label: "Upload", primary: true, onClick: pickFiles, disabled: busy }]} />
      )
    ) : visible.length === 0 ? (
      <Empty kind="results" title="No files of this type" body="Pick another filter or load more files." />
    ) : (
      false
    );

  return (
    <div ref={setPanel} className="relative flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        {header}
        <div
          className="relative flex min-h-0 flex-1 flex-col"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            // Ignore dragleave fired while moving between the gallery's own children.
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragging(false);
            void handleFiles(e.dataTransfer.files);
          }}
        >
          <SectionBody
            className="px-4 pt-4 pb-24"
            error={!list.page && list.error}
            errorTitle="Couldn't load files"
            onRetry={() => void list.load(null)}
            loading={!list.page}
            skeleton={<MasonrySkeleton />}
            empty={empty}
          >
            <div ref={gridRef} className="flex items-start gap-2.5">
              {columns.map((column, i) => (
                // Column buckets are positional, so the index is the identity.
                <div key={i} className="flex min-w-0 flex-1 flex-col gap-2.5">
                  {column.map((item) => (
                    <AssetTile key={item.key} item={item} selected={item.key === selectedKey} onSelect={() => setSelectedKey(item.key === selectedKey ? null : item.key)} />
                  ))}
                </div>
              ))}
            </div>
            {list.page?.next && (
              <div className="flex justify-center py-4">
                <Button variant="outline" size="sm" disabled={list.loading} onClick={() => void list.load(list.page!.next)}>
                  {list.loading && <Spinner className="size-3.5" />}
                  {list.loading ? "Loading…" : "Load more"}
                </Button>
              </div>
            )}
          </SectionBody>

          {dragging && (
            <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5 text-sm font-medium text-primary">Drop to upload</div>
          )}

          <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
            <div className="pointer-events-auto flex w-full max-w-xl items-center gap-2 rounded-full border border-border bg-background/80 p-1.5 shadow-lg backdrop-blur-xl">
              <button type="button" disabled={busy} onClick={pickFiles} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full text-left text-sm text-muted-foreground disabled:opacity-60">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
                  <Plus size={16} />
                </span>
                <span className="truncate">
                  Drag files here or click to upload<span className="text-muted-foreground/70"> · up to {limitLabel(api.maxBytes)}</span>
                </span>
              </button>
              <Button size="sm" disabled={busy} onClick={pickFiles}>
                {busy ? <Spinner className="size-3.5" /> : <Upload01 size={14} />}
                {busy ? `Uploading ${uploading}…` : "Upload"}
              </Button>
            </div>
          </div>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            // Copy the files out before the reset: e.target.files is live.
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void handleFiles(files);
          }}
        />
      </div>

      {selected && (
        <AssetDetails
          key={selected.key}
          item={selected}
          onClose={() => setSelectedKey(null)}
          onReplace={() => {
            setReplacing(selected);
            setSelectedKey(null);
          }}
          onDelete={() => setPendingDelete(selected)}
        />
      )}

      {replacing && (
        <ReplaceAssetSheet
          key={replacing.key}
          api={api}
          item={replacing}
          container={panel}
          onClose={() => {
            setSelectedKey(replacing.key);
            setReplacing(null);
          }}
          onReplaced={() => void list.load(null)}
        />
      )}

      <DeleteAssetDialog
        api={api}
        item={pendingDelete}
        onClose={() => setPendingDelete(null)}
        onDeleted={(key) => {
          if (key === selectedKey) setSelectedKey(null);
          void list.load(null);
        }}
      />
    </div>
  );
}

/** What a file looks like in the gallery and in its details. */
function AssetPreview({ item, controls, onDimensions }: { item: Asset; controls?: boolean; onDimensions?(d: Dimensions): void }) {
  const kind = assetKind(item.key);
  const src = previewUrl(item.publicUrl, item.lastModified);
  if (kind === "image")
    return (
      <img
        src={src}
        alt={displayName(item.key)}
        loading="lazy"
        className="block h-auto w-full"
        onLoad={(e) => onDimensions?.({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
      />
    );
  if (kind === "video")
    return (
      <video
        // `#t=0.1` makes browsers that skip the poster frame paint one.
        src={`${src}#t=0.1`}
        preload="metadata"
        muted
        playsInline
        controls={controls}
        className="block h-auto w-full"
        onLoadedMetadata={(e) => onDimensions?.({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
      />
    );
  return (
    <div className="flex aspect-[4/3] items-center justify-center">
      <File02 size={32} className="text-muted-foreground" />
    </div>
  );
}

function AssetTile({ item, selected, onSelect }: { item: Asset; selected: boolean; onSelect(): void }) {
  const name = displayName(item.key);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`Show details for ${name}`}
      title={name}
      className={cn(
        "group relative block w-full overflow-hidden rounded-xl bg-muted text-left outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "ring-2 ring-foreground" : "shadow-edge hover:ring-2 hover:ring-border",
      )}
    >
      <AssetPreview item={item} />
      {assetKind(item.key) === "video" && (
        <span className="absolute top-2 left-2 flex size-7 items-center justify-center rounded-full bg-black/45 text-white">
          <Play size={12} />
        </span>
      )}
      <span className="absolute inset-x-0 bottom-0 flex items-end gap-2 bg-gradient-to-t from-black/60 to-transparent px-2.5 pt-8 pb-2 text-xs text-white">
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        <span className="shrink-0 opacity-80">{formatSize(item.size)}</span>
      </span>
    </button>
  );
}

function AssetDetails({ item, onClose, onReplace, onDelete }: { item: Asset; onClose(): void; onReplace(): void; onDelete(): void }) {
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const [copied, setCopied] = useState(false);
  const name = displayName(item.key);
  const uploaded = item.lastModified ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(item.lastModified)) : null;

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(item.publicUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy the URL");
    }
  };

  return (
    <aside className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border p-4">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium" title={name}>
          {name}
        </p>
        <Button variant="ghost" size="icon-sm" aria-label="Close details" onClick={onClose}>
          <XClose size={16} />
        </Button>
      </div>
      <div className="overflow-hidden rounded-xl bg-muted shadow-edge">
        <AssetPreview item={item} controls onDimensions={setDimensions} />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <Fact label="Type">{extensionTag(item.key).toUpperCase()}</Fact>
        <Fact label="Size">{formatSize(item.size)}</Fact>
        {dimensions && <Fact label="Dimensions">{`${dimensions.width} × ${dimensions.height}`}</Fact>}
        {uploaded && <Fact label="Uploaded">{uploaded}</Fact>}
      </dl>
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted-foreground">URL</p>
        <div className="flex items-center gap-2">
          <Input readOnly value={item.publicUrl} aria-label="URL" className="h-8 min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <Button variant="outline" size="sm" onClick={() => void copyUrl()}>
            {copied ? <Check size={14} /> : <Copy01 size={14} />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
      <div className="mt-auto flex items-center gap-2 pt-2">
        <Button variant="outline" size="sm" onClick={onReplace}>
          <RefreshCcw01 size={14} /> Replace
        </Button>
        <Button variant="outline" size="sm" asChild>
          <a href={item.publicUrl} target="_blank" rel="noreferrer">
            <LinkExternal01 size={14} /> Open
          </a>
        </Button>
        <Button variant="ghost" size="sm" className="ml-auto text-destructive hover:text-destructive" onClick={onDelete}>
          <Trash01 size={14} /> Delete
        </Button>
      </div>
    </aside>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate">{children}</dd>
    </div>
  );
}

/** Tallest a comparison card gets; keep in sync with `h-[min(45vh,28rem)]`. */
const COMPARE_HEIGHT = "min(45vh, 28rem)";
const compareCardWidth = (d: Dimensions) => `min(100%, calc(${COMPARE_HEIGHT} * ${d.width / d.height}), ${d.width}px)`;
const dimsText = (d: Dimensions | null) => (d ? `${d.width} × ${d.height}` : null);

/** One side of the replace comparison: a card in the file's own shape. */
function ComparePreview({ src, kind, alt, onDimensions }: { src: string; kind: AssetKind; alt: string; onDimensions(d: Dimensions): void }) {
  if (kind === "image")
    return <img src={src} alt={alt} className="max-h-full max-w-full rounded-xl shadow-edge" onLoad={(e) => onDimensions({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} />;
  if (kind === "video")
    return (
      <video
        src={`${src}#t=0.1`}
        preload="metadata"
        muted
        playsInline
        controls
        className="max-h-full max-w-full rounded-xl shadow-edge"
        onLoadedMetadata={(e) => onDimensions({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
      />
    );
  return (
    <div className="flex aspect-[4/3] max-h-full w-full max-w-xs items-center justify-center rounded-xl bg-muted shadow-edge">
      <File02 size={32} className="text-muted-foreground" />
    </div>
  );
}

/** Replace a file in place: the URL stays, so every page that uses it shows the new one. */
function ReplaceAssetSheet({ api, item, container, onClose, onReplaced }: { api: AssetsApi; item: Asset; container: HTMLElement | null; onClose(): void; onReplaced(): void }) {
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [before, setBefore] = useState<Dimensions | null>(null);
  const [after, setAfter] = useState<Dimensions | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const name = displayName(item.key);
  const format = extensionTag(item.key).toUpperCase();
  const formatOk = !file || sameFormat(item.key, file.name);
  const ratioChanged = formatOk && !!before && !!after && aspectRatioDiffers(after, before);

  const choose = (next: File | undefined) => {
    if (!next) return;
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    setFile(next);
    setFileUrl(URL.createObjectURL(next));
    setAfter(null);
  };
  const close = () => {
    if (pending) return;
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    onClose();
  };
  const confirm = async () => {
    if (!file || !formatOk) return;
    setPending(true);
    try {
      await api.upload(file, item.key);
      toast.success("File replaced");
      onReplaced();
      setPending(false);
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      onClose();
    } catch (e) {
      setPending(false);
      toast.error("Could not replace the file", { description: errText(e) });
    }
  };

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent side="bottom" container={container} className="gap-0 rounded-t-2xl border-0">
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-border" />
        <SheetHeader className="px-6 pt-3 pb-2">
          <SheetTitle>Replace {name}</SheetTitle>
          <SheetDescription>The URL stays the same: wherever this file appears, the new one appears instead.</SheetDescription>
        </SheetHeader>
        <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-4 px-6 py-4">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Before</p>
            <div className="flex h-[min(45vh,28rem)] items-center justify-center">
              <ComparePreview src={previewUrl(item.publicUrl, item.lastModified)} kind={assetKind(item.key)} alt={name} onDimensions={setBefore} />
            </div>
            <div className="min-w-0 text-xs">
              <p className="truncate font-medium">{name}</p>
              <p className="text-muted-foreground">{[formatSize(item.size), dimsText(before)].filter(Boolean).join(" · ")}</p>
            </div>
          </div>
          <ChevronRight size={18} className="self-center text-muted-foreground" aria-hidden />
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">After</p>
            <div
              className="flex h-[min(45vh,28rem)] items-center justify-center"
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragging(false);
                choose(e.dataTransfer.files[0]);
              }}
            >
              {file && fileUrl ? (
                <ComparePreview src={fileUrl} kind={assetKind(file.name)} alt={file.name} onDimensions={setAfter} />
              ) : (
                <div
                  className={cn("flex max-h-full flex-col items-center justify-center gap-3 rounded-xl bg-muted p-4 text-center text-sm text-muted-foreground", dragging && "bg-primary/5 ring-2 ring-primary")}
                  style={{ width: before ? compareCardWidth(before) : "100%", aspectRatio: before ? `${before.width} / ${before.height}` : "16 / 9" }}
                >
                  <Upload01 size={20} />
                  Drag the new file here
                  <Button variant="outline" size="sm" onClick={() => input.current?.click()}>
                    Choose file
                  </Button>
                </div>
              )}
            </div>
            <div className="min-w-0 text-xs">
              {file ? (
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{file.name}</p>
                    <p className="text-muted-foreground">{[formatSize(file.size), dimsText(after)].filter(Boolean).join(" · ")}</p>
                  </div>
                  <Button variant="outline" size="sm" disabled={pending} onClick={() => input.current?.click()}>
                    Choose another
                  </Button>
                </div>
              ) : (
                <>
                  <p className="font-medium text-muted-foreground">No file yet</p>
                  <p className="text-muted-foreground">Use the same format ({format}) and proportion</p>
                </>
              )}
              {!formatOk && (
                <p className="mt-1 flex items-center gap-1 text-destructive">
                  <AlertTriangle size={12} className="shrink-0" /> Choose a {format} file to keep the same format.
                </p>
              )}
              {ratioChanged && (
                <p className="mt-1 flex items-center gap-1 text-warning">
                  <AlertTriangle size={12} className="shrink-0" /> Different proportion: it may look cropped or stretched where it appears.
                </p>
              )}
            </div>
          </div>
        </div>
        <SheetFooter className="flex-row items-center gap-2 px-6 pt-1 pb-5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{file ? "Pages may show the old file until their cache expires." : "Choose the new file to compare."}</p>
          <Button variant="ghost" size="sm" disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button size="sm" disabled={!file || !formatOk || pending} onClick={() => void confirm()}>
            {pending && <Spinner className="size-3.5" />}
            {pending ? "Replacing…" : "Replace"}
          </Button>
        </SheetFooter>
        <input
          ref={input}
          type="file"
          className="hidden"
          accept={acceptFor(item.key)}
          onChange={(e) => {
            const next = e.target.files?.[0];
            e.target.value = "";
            choose(next);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}

function DeleteAssetDialog({ api, item, onClose, onDeleted }: { api: AssetsApi; item: Asset | null; onClose(): void; onDeleted(key: string): void }) {
  const [pending, setPending] = useState(false);
  const confirmDelete = async () => {
    if (!item) return;
    setPending(true);
    try {
      await api.remove(item.key);
      toast.success("File deleted");
      onDeleted(item.key);
      onClose();
    } catch (e) {
      toast.error("Could not delete the file", { description: errText(e) });
    } finally {
      setPending(false);
    }
  };
  return (
    <AlertDialog open={!!item} onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {item ? displayName(item.key) : "file"}?</AlertDialogTitle>
          <AlertDialogDescription>The file is removed from storage right away, also from the live site. Pages that use its URL show a broken image. This can't be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              void confirmDelete();
            }}
          >
            {pending && <Spinner className="size-3.5" />}
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const SKELETON_HEIGHTS = ["h-40", "h-56", "h-32", "h-48", "h-36", "h-52", "h-44", "h-28", "h-60", "h-40"];

/** The loading masonry: tiles of mixed heights in the gallery's columns. */
export function MasonrySkeleton() {
  return (
    <div className="flex items-start gap-2.5">
      {Array.from({ length: 5 }, (_, c) => (
        <div key={c} className={cn("min-w-0 flex-1 flex-col gap-2.5", c < 2 ? "flex" : c < 4 ? "hidden md:flex" : "hidden lg:flex")}>
          {[0, 1].map((r) => (
            <Skeleton key={r} className={cn("w-full rounded-xl", SKELETON_HEIGHTS[(c * 2 + r) % SKELETON_HEIGHTS.length])} />
          ))}
        </div>
      ))}
    </div>
  );
}
