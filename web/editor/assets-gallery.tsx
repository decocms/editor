// The Assets section: a port of Studio's v8 Assets gallery (apps/web/src/layouts/main-panel-tabs/assets-gallery.tsx,
// by Thais, #8531/#8543/#8562) on the editor's frame and design system. A masonry of the site's files with kind
// filters and search, a details panel (preview, facts, URL to copy, open, replace, delete), an in-place replace that
// keeps the URL (before/after, same format, proportion warning) and a floating upload bar that also takes drops.
import { localeTag, tr } from "@/i18n/use-t.ts";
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
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { useFocus } from "./focus";
import { BigButton, Chips, Facts, PillOver, SearchField, Tile, usePill } from "./pill";
import { Ask } from "./ui/ask";
import { Settled } from "./ui/settled";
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
  { id: "all", get label() {
      return tr("assets.all");
    } },
  { id: "image", get label() {
      return tr("assets.images");
    } },
  { id: "video", get label() {
      return tr("assets.videos");
    } },
  { id: "document", get label() {
      return tr("assets.documents");
    } },
];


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

/** `canUpload` false: a phone has no "Upload", no "Replace" and no "Delete". */
export function AssetsGallery({ api, canUpload = true }: { api: AssetsApi; canUpload?: boolean }) {
  const [search, setSearch] = useState("");
  const list = useAssetList(api, search);
  const [kind, setKind] = useState<KindFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<Asset | null>(null);
  // More than one can go at a time, on a slow network: each ends only what is its own.
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  const [replacing, setReplacing] = useState<Asset | null>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [gridWidth, gridRef] = useElementWidth();
  const phone = usePill() !== null;

  // A failed refresh or "load more" keeps the files on screen and says so in a toast; the first load shows the error state.
  const hasPage = !!list.page;
  useEffect(() => {
    if (list.error && hasPage) toast.error(tr("assets.couldntLoadFiles"), { description: list.error });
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
    if (failures.length) toast.error(failures.length === arr.length ? tr("assets.couldNotUploadTheFiles") : tr("assets.couldNotUploadOfFiles", { failed: failures.length, total: arr.length }), { description: failures.join(" · ") });
    else toast.success(arr.length === 1 ? tr("assets.fileUploaded") : tr("assets.filesUploaded", { count: arr.length }));
  };

  const openKey = useRef(selectedKey);
  openKey.current = selectedKey;
  // The search can change while a file goes.
  const reload = useRef(list.load);
  reload.current = list.load;
  const deleteFile = async (item: Asset) => {
    if (deleting.has(item.key)) return;
    setDeleting((now) => new Set(now).add(item.key));
    try {
      await api.remove(item.key);
      toast.success(tr("assets.fileDeleted"));
      // Its picture goes too, so its drawer has nowhere to give the focus back to: the title of the screen takes it.
      if (phone && openKey.current === item.key) setTimeout(() => panel?.querySelector("h1")?.focus({ preventScroll: true }));
      setSelectedKey((now) => (now === item.key ? null : now));
      setPendingDelete((now) => (now?.key === item.key ? null : now));
      await reload.current(null);
    } catch (e) {
      toast.error(tr("assets.couldNotDeleteTheFile"), { description: errText(e) });
    } finally {
      setDeleting((now) => new Set([...now].filter((key) => key !== item.key)));
    }
  };

  // The drawer gives the focus back to the file that it came from.
  const opener = useRef<HTMLButtonElement | null>(null);
  const closeDrawer = () => {
    setSelectedKey(null);
    setTimeout(() => opener.current?.isConnected && opener.current.focus({ preventScroll: true }));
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
      title={tr("editor.assets")}
      description={storage ? tr("assets.storage", { name: storage.name }) : tr("assets.description")}
      actions={
        storage !== null && (
          <>
            <ToggleGroup
              type="single"
              variant="segmented"
              size="sm"
              value={kind}
              aria-label={tr("assets.filterByType")}
              onValueChange={(v) => KINDS.some((k) => k.id === v) && setKind(v as KindFilter)}
            >
              {KINDS.map((k) => (
                <ToggleGroupItem key={k.id} value={k.id}>
                  {k.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <SearchInput value={search} onChange={setSearch} isSearching={!!list.page && list.loading && !!search} placeholder={tr("assets.searchFiles")} className="w-56 shrink-0" />
          </>
        )
      }
      phone={
        storage === null
          ? undefined
          : {
              bar: canUpload ? { action: { label: busy ? tr("assets.uploading", { uploading }) : tr("assets.upload"), icon: Upload01, busy, disabled: !list.page, onClick: pickFiles } } : null,
              tools: (
                <>
                  <SearchField value={search} onChange={setSearch} placeholder={tr("assets.searchFiles")} className="mb-0" />
                  <Chips<KindFilter> label={tr("assets.filterByType")} value={kind} onChange={setKind} options={KINDS.map((k) => [k.id as KindFilter, k.label] as const)} />
                </>
              ),
            }
      }
    />
  );

  if (storage === null)
    return (
      <>
        {header}
        <EmptyWithPrompt title={tr("assets.noAssetStorage")} body={tr("assets.linkTheProjectToItsSite")} docs={[DOCS.assets]} task="Set up asset storage (images and files) for {site}: link the project to its site in deco Studio" />
      </>
    );

  const empty =
    items.length === 0 ? (
      search.trim() ? (
        <Empty kind="results" title={tr("assets.noFileMatches")} body={tr("assets.tryAnotherSearchOrLoadMore")} />
      ) : (
        <Empty kind="none" title={tr("assets.noFilesYet")} body={phone ? (canUpload ? tr("assets.useUpload") : undefined) : tr("assets.dropFilesHereOrUseUpload")} actions={phone ? [] : [{ label: tr("assets.upload"), primary: true, onClick: pickFiles, disabled: busy }]} />
      )
    ) : visible.length === 0 ? (
      <Empty kind="results" title={tr("assets.noFilesOfThisType")} body={tr("assets.pickAnotherFilterOrLoadMore")} />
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
            className={cn("px-4 pt-4 pb-24", phone && "pt-0 pb-4")}
            error={!list.page && list.error}
            errorTitle={tr("assets.couldntLoadFiles")}
            onRetry={() => void list.load(null)}
            loading={!list.page}
            skeleton={<MasonrySkeleton />}
            empty={empty}
          >
            <div ref={gridRef} className="flex items-start gap-2.5">
              {columns.map((column, i) => (
                // Column buckets are positional, so the index is the identity.
                <div key={i} className="flex min-w-0 flex-1 flex-col gap-2.5">
                  {column.map((item) =>
                    phone ? (
                      <PhoneAssetTile
                        key={item.key}
                        item={item}
                        onOpen={(el) => {
                          opener.current = el;
                          setSelectedKey(item.key);
                        }}
                      />
                    ) : (
                      <AssetTile key={item.key} item={item} selected={item.key === selectedKey} onSelect={() => setSelectedKey(item.key === selectedKey ? null : item.key)} />
                    ),
                  )}
                </div>
              ))}
            </div>
            {list.page?.next && (
              <div className="flex justify-center py-4">
                <Button variant="outline" size="sm" className={cn(phone && "h-11 rounded-full px-5 text-[15px]")} disabled={list.loading} onClick={() => void list.load(list.page!.next)}>
                  {list.loading && <Spinner className="size-3.5" />}
                  {list.loading ? tr("common.loading") : tr("common.loadMore")}
                </Button>
              </div>
            )}
          </SectionBody>

          {dragging && (
            <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5 text-sm font-medium text-primary">{tr("assets.dropToUpload")}</div>
          )}

          {/* On a phone the bar has Upload, and there is nothing to drag. */}
          <div className={cn("pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4", phone && "hidden")}>
            <div className="pointer-events-auto flex w-full max-w-xl items-center gap-2 rounded-full border border-border bg-background p-1.5 shadow-lg">
              <button type="button" disabled={busy} onClick={pickFiles} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full text-left text-sm text-muted-foreground disabled:opacity-60">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
                  <Plus size={16} />
                </span>
                <span className="truncate">
                  {tr("assets.dragFilesHereOrClickTo")}<span className="text-muted-foreground/70"> {tr("assets.upTo", { size: limitLabel(api.maxBytes) })}</span>
                </span>
              </button>
              <Button size="sm" disabled={busy} onClick={pickFiles}>
                {busy ? <Spinner className="size-3.5" /> : <Upload01 size={14} />}
                {busy ? tr("assets.uploading", { uploading }) : tr("assets.upload")}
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

      {phone && <AssetDrawer item={selected} canWrite={canUpload} deleting={!!selected && deleting.has(selected.key)} onClose={closeDrawer} onReplace={() => setReplacing(selected)} onDelete={() => setPendingDelete(selected)} />}
      {selected && !phone && (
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
            // On a phone the file's drawer stayed open under this one.
            if (!phone) setSelectedKey(replacing.key);
            setReplacing(null);
          }}
          onReplaced={() => void list.load(null)}
        />
      )}

      {phone ? (
        <Ask
          question={pendingDelete && { title: tr("assets.delete", { name: displayName(pendingDelete.key) }), text: <DeleteText item={pendingDelete} />, action: tr("common.delete"), destructive: true }}
          onClose={() => setPendingDelete(null)}
          onYes={() => void deleteFile(pendingDelete!)}
        />
      ) : (
        <DeleteAssetDialog item={pendingDelete} pending={!!pendingDelete && deleting.has(pendingDelete.key)} onClose={() => setPendingDelete(null)} onConfirm={(item) => void deleteFile(item)} />
      )}
    </div>
  );
}

/** Two files can have the same name: the end of the address and the date say which one goes. */
function DeleteText({ item }: { item: Asset }) {
  const uploaded = uploadedOn(item);
  return (
    <>
      <p className="pb-2 text-foreground [overflow-wrap:anywhere]">{uploaded ? `${item.key} · ${uploaded}` : item.key}</p>
      <p>{tr("assets.theFileIsRemovedFromStorage")}</p>
    </>
  );
}

/** What a file looks like in the gallery and in its details. */
function AssetPreview({ item, controls, onDimensions, onFail, className = "block h-auto w-full" }: { item: Asset; controls?: boolean; onDimensions?(d: Dimensions): void; onFail?(): void; className?: string }) {
  const kind = assetKind(item.key);
  const src = previewUrl(item.publicUrl, item.lastModified);
  if (kind === "image")
    return (
      <img
        src={src}
        alt={displayName(item.key)}
        loading="lazy"
        className={className}
        onLoad={(e) => onDimensions?.({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        onError={(e) => {
          e.currentTarget.style.display = "none";
          onFail?.();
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
        className={className}
        onError={onFail}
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
      aria-label={tr("assets.showDetailsFor", { name })}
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

/** A file on a phone: its name is under the picture, not over it. */
function PhoneAssetTile({ item, onOpen }: { item: Asset; onOpen(el: HTMLButtonElement): void }) {
  const name = displayName(item.key);
  return (
    <button type="button" onClick={(e) => onOpen(e.currentTarget)} aria-haspopup="dialog" aria-label={tr("assets.showDetailsFor", { name })} className="block w-full rounded-2xl text-left active:opacity-80 focus-ring">
      <span className="relative block min-h-16 overflow-hidden rounded-2xl bg-muted">
        <AssetPreview item={item} />
        {assetKind(item.key) === "video" && (
          <span className="absolute top-2 left-2 flex size-7 items-center justify-center rounded-full bg-black/60 text-white">
            <Play size={12} />
          </span>
        )}
      </span>
      <span className="block px-1 pt-1.5 pb-1 text-[13px] leading-[18px]">
        <span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span>
      </span>
    </button>
  );
}

const uploadedOn = (item: Asset) => (item.lastModified ? new Intl.DateTimeFormat(localeTag(), { dateStyle: "medium" }).format(new Date(item.lastModified)) : null);

/** A file open on a phone: the drawer of the bar. `item` null: closed. */
function AssetDrawer({ item, canWrite, deleting, onClose, onReplace, onDelete }: { item: Asset | null; canWrite: boolean; deleting: boolean; onClose(): void; onReplace(): void; onDelete(): void }) {
  return (
    <PillOver open={!!item} onClose={onClose} title={item ? displayName(item.key) : ""} subtitle={item && <span role="status">{deleting ? tr("assets.deleting") : formatSize(item.size)}</span>}>
      {item && <AssetDrawerBody key={item.key} item={item} canWrite={canWrite} deleting={deleting} onReplace={onReplace} onDelete={onDelete} />}
    </PillOver>
  );
}

function AssetDrawerBody({ item, canWrite, deleting, onReplace, onDelete }: { item: Asset; canWrite: boolean; deleting: boolean; onReplace(): void; onDelete(): void }) {
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const [noPicture, setNoPicture] = useState(false);
  const { copied, copyUrl } = useCopyUrl(item.publicUrl);
  const vtex = item.source === "vtex";
  const uploaded = uploadedOn(item);
  const changes = canWrite && !vtex;
  return (
    <>
      {noPicture ? (
        <p className="rounded-[18px] bg-muted px-3.5 py-3 text-[15px] leading-[21px]">{tr("assets.cantBeShown")}</p>
      ) : (
      // A height that is known before the picture is: the drawer does not grow when it loads.
      <div className={cn("flex items-center justify-center overflow-hidden rounded-[18px] bg-muted", assetKind(item.key) === "document" ? "h-32" : "h-[min(42dvh,340px)]")}>
        <AssetPreview item={item} controls onDimensions={setDimensions} onFail={() => setNoPicture(true)} className="max-h-full max-w-full" />
      </div>
      )}
      {/* The drawer opens under the finger that opened it: the second tap of a double tap is not for "Open". */}
      <Settled at={item.key}>
      {/* Four in a row need 360 px: below that, two rows. */}
      <div className={cn("mt-3 grid gap-2", changes ? "grid-cols-4 max-[359px]:grid-cols-2" : "grid-cols-2")}>
        <Tile icon={copied ? Check : Copy01} label={copied ? tr("common.copied") : tr("assets.copyUrl")} onClick={() => void copyUrl()} />
        <Tile icon={LinkExternal01} label={tr("common.open")} href={item.publicUrl} />
        {changes && <Tile icon={RefreshCcw01} label={tr("assets.replace")} disabled={deleting} onClick={onReplace} />}
        {changes && <Tile icon={Trash01} label={tr("common.delete")} destructive disabled={deleting} onClick={onDelete} />}
      </div>
      </Settled>
      <span role="status" className="sr-only">
        {copied && tr("common.copied")}
      </span>
      {vtex && <p className="px-1 pt-3 text-[15px] leading-[21px] text-muted-foreground">{tr("assets.inVtex")}</p>}
      <Facts
        items={[
          [tr("assets.type"), extensionTag(item.key).toUpperCase()],
          [tr("assets.size"), formatSize(item.size)],
          ...(dimensions ? [[tr("assets.dimensions"), `${dimensions.width} × ${dimensions.height}`] as [string, string]] : []),
          ...(uploaded ? [[tr("assets.uploaded"), uploaded] as [string, string]] : []),
        ]}
      />
      {/* The whole address, to read and to copy by hand where the browser refuses the clipboard. */}
      <p className="px-1 text-[13px] leading-[18px] text-muted-foreground">URL</p>
      <p className="px-1 text-[15px] leading-[21px] select-text [overflow-wrap:anywhere]">{item.publicUrl}</p>
    </>
  );
}

function useCopyUrl(url: string) {
  const [copied, setCopied] = useState(false);
  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(tr("assets.couldNotCopyTheUrl"));
    }
  };
  return { copied, copyUrl };
}

function AssetDetails({ item, onClose, onReplace, onDelete }: { item: Asset; onClose(): void; onReplace(): void; onDelete(): void }) {
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const { copied, copyUrl } = useCopyUrl(item.publicUrl);
  const name = displayName(item.key);
  const vtex = item.source === "vtex";
  const uploaded = uploadedOn(item);

  return (
    <aside className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border p-4">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium" title={name}>
          {name}
        </p>
        <Button variant="ghost" size="icon-sm" aria-label={tr("assets.closeDetails")} onClick={onClose}>
          <XClose size={16} />
        </Button>
      </div>
      <div className="overflow-hidden rounded-xl bg-muted shadow-edge">
        <AssetPreview item={item} controls onDimensions={setDimensions} />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <Fact label={tr("assets.type")}>{extensionTag(item.key).toUpperCase()}</Fact>
        <Fact label={tr("assets.size")}>{formatSize(item.size)}</Fact>
        {dimensions && <Fact label={tr("assets.dimensions")}>{`${dimensions.width} × ${dimensions.height}`}</Fact>}
        {uploaded && <Fact label={tr("assets.uploaded")}>{uploaded}</Fact>}
      </dl>
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted-foreground">URL</p>
        <div className="flex items-center gap-2">
          <Input readOnly value={item.publicUrl} aria-label="URL" className="h-8 min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <Button variant="outline" size="sm" onClick={() => void copyUrl()}>
            {copied ? <Check size={14} /> : <Copy01 size={14} />}
            {copied ? tr("common.copied") : tr("common.copy")}
          </Button>
        </div>
      </div>
      {vtex && <p className="text-xs text-muted-foreground">{tr("assets.inVtex")}</p>}
      <div className="mt-auto flex items-center gap-2 pt-2">
        {!vtex && (
          <Button variant="outline" size="sm" onClick={onReplace}>
            <RefreshCcw01 size={14} /> {tr("assets.replace")}
          </Button>
        )}
        <Button variant="outline" size="sm" asChild>
          <a href={item.publicUrl} target="_blank" rel="noreferrer">
            <LinkExternal01 size={14} /> {tr("common.open")}
          </a>
        </Button>
        {!vtex && (
          <Button variant="ghost" size="sm" className="ml-auto text-destructive hover:text-destructive" onClick={onDelete}>
            <Trash01 size={14} /> {tr("common.delete")}
          </Button>
        )}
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

/** One side of the comparison in the drawer of a phone. */
function PhoneCompare({ label, name, facts, children }: { label: string; name: string; facts: string; children: ReactNode }) {
  return (
    <figure className="min-w-0">
      <p className="pb-1.5 text-[13px] leading-[18px] text-muted-foreground">{label}</p>
      <div className="flex h-36 items-center justify-center overflow-hidden rounded-[18px] bg-muted p-2 text-muted-foreground">{children}</div>
      <figcaption className="pt-1.5 text-[13px] leading-[18px]">
        <span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span>
        <span className="text-muted-foreground">{facts}</span>
      </figcaption>
    </figure>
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
  const phone = usePill() !== null;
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
      toast.success(tr("assets.fileReplaced"));
      onReplaced();
      setPending(false);
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      onClose();
    } catch (e) {
      setPending(false);
      toast.error(tr("assets.couldNotReplaceTheFile"), { description: errText(e) });
    }
  };

  const picker = (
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
  );

  // The comparison is the question: it names the file, says that the live site changes, and waits for the button.
  if (phone)
    return (
      <PillOver
        open
        onClose={close}
        back={{ label: name, go: close }}
        title={tr("assets.replace")}
        footer={
          <div className="flex flex-col gap-2">
            <BigButton quiet disabled={pending} onClick={() => input.current?.click()}>
              {file ? tr("assets.chooseAnother") : tr("assets.chooseFile")}
            </BigButton>
            <BigButton disabled={!file || !formatOk || pending} onClick={() => void confirm()}>
              {pending && <Spinner className="size-4" />}
              {pending ? tr("assets.replacing") : tr("assets.replace")}
            </BigButton>
          </div>
        }
      >
        <p className="px-1 pb-3 text-[15px] leading-[21px] text-muted-foreground">{tr("assets.replacedAtOnce")}</p>
        {/* Over the pictures: on a small phone what is under them is out of sight. */}
        <div role="status" className="px-1 text-[15px] leading-[21px]">
          {(!formatOk || ratioChanged) && (
            <p className="flex gap-2 pb-3">
              <AlertTriangle size={18} className={cn("mt-0.5 shrink-0", formatOk ? "text-warning" : "text-destructive")} />
              {formatOk ? tr("assets.differentProportionItMayLookCropped") : tr("assets.chooseAFileToKeepThe", { format })}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 px-1">
          <PhoneCompare label={tr("common.before")} name={name} facts={[formatSize(item.size), dimsText(before)].filter(Boolean).join(" · ")}>
            <ComparePreview src={previewUrl(item.publicUrl, item.lastModified)} kind={assetKind(item.key)} alt={name} onDimensions={setBefore} />
          </PhoneCompare>
          <PhoneCompare label={tr("common.after")} name={file?.name ?? tr("assets.noFileYet")} facts={file ? [formatSize(file.size), dimsText(after)].filter(Boolean).join(" · ") : tr("assets.useTheSameFormatAndProportion", { format })}>
            {file && fileUrl ? <ComparePreview src={fileUrl} kind={assetKind(file.name)} alt={file.name} onDimensions={setAfter} /> : <Upload01 size={24} aria-hidden />}
          </PhoneCompare>
        </div>
        {file && formatOk && <p className="px-1 pt-3 text-[13px] leading-[18px] text-muted-foreground">{tr("assets.pagesMayShowTheOldFile")}</p>}
        {picker}
      </PillOver>
    );

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent side="bottom" container={container} className="gap-0 rounded-t-2xl border-0">
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-border" />
        <SheetHeader className="px-6 pt-3 pb-2">
          <SheetTitle>{tr("assets.replace2", { name })}</SheetTitle>
          <SheetDescription>{tr("assets.theUrlStaysTheSameWherever")}</SheetDescription>
        </SheetHeader>
        <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-4 px-6 py-4">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{tr("common.before")}</p>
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
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{tr("common.after")}</p>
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
                  {tr("assets.dragTheNewFileHere")}
                  <Button variant="outline" size="sm" onClick={() => input.current?.click()}>
                    {tr("assets.chooseFile")}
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
                    {tr("assets.chooseAnother")}
                  </Button>
                </div>
              ) : (
                <>
                  <p className="font-medium text-muted-foreground">{tr("assets.noFileYet")}</p>
                  <p className="text-muted-foreground">{tr("assets.useTheSameFormatAndProportion", { format })}</p>
                </>
              )}
              {!formatOk && (
                <p className="mt-1 flex items-center gap-1 text-destructive">
                  <AlertTriangle size={12} className="shrink-0" /> {tr("assets.chooseAFileToKeepThe", { format })}
                </p>
              )}
              {ratioChanged && (
                <p className="mt-1 flex items-center gap-1 text-warning">
                  <AlertTriangle size={12} className="shrink-0" /> {tr("assets.differentProportionItMayLookCropped")}
                </p>
              )}
            </div>
          </div>
        </div>
        <SheetFooter className="flex-row items-center gap-2 px-6 pt-1 pb-5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{file ? tr("assets.pagesMayShowTheOldFile") : tr("assets.chooseTheNewFileToCompare")}</p>
          <Button variant="ghost" size="sm" disabled={pending} onClick={close}>
            {tr("common.cancel")}
          </Button>
          <Button size="sm" disabled={!file || !formatOk || pending} onClick={() => void confirm()}>
            {pending && <Spinner className="size-3.5" />}
            {pending ? tr("assets.replacing") : tr("assets.replace")}
          </Button>
        </SheetFooter>
        {picker}
      </SheetContent>
    </Sheet>
  );
}

function DeleteAssetDialog({ item, pending, onClose, onConfirm }: { item: Asset | null; pending: boolean; onClose(): void; onConfirm(item: Asset): void }) {
  return (
    <AlertDialog open={!!item} onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("assets.delete", { name: item ? displayName(item.key) : tr("assets.file") })}</AlertDialogTitle>
          <AlertDialogDescription>{tr("assets.theFileIsRemovedFromStorage")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{tr("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              if (item) onConfirm(item);
            }}
          >
            {pending && <Spinner className="size-3.5" />}
            {tr("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const SKELETON_HEIGHTS = ["h-40", "h-56", "h-32", "h-48", "h-36", "h-52", "h-44", "h-28", "h-60", "h-40"];

/** The loading masonry: tiles of mixed heights in the gallery's columns. */
export function MasonrySkeleton() {
  const phone = useFocus().on;
  return (
    <div className="flex items-start gap-2.5">
      {Array.from({ length: 5 }, (_, c) => (
        <div key={c} className={cn("min-w-0 flex-1 flex-col gap-2.5", c < 2 ? "flex" : c < 4 ? "hidden md:flex" : "hidden lg:flex")}>
          {[0, 1].map((r) => (
            <Fragment key={r}>
              <Skeleton className={cn("w-full rounded-xl", phone && "rounded-2xl", SKELETON_HEIGHTS[(c * 2 + r) % SKELETON_HEIGHTS.length])} />
              {/* The name under each file. */}
              {phone && <Skeleton className="mx-1 mb-2 h-3 w-2/3" />}
            </Fragment>
          ))}
        </div>
      ))}
    </div>
  );
}
