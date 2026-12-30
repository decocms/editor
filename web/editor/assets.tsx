// Assets: the site's files in Studio's storage (https://assets.decocms.com/<site>/… for v8 sites). A gallery with
// upload (button or drop), search, copy URL and delete is the Assets section (assets-gallery.tsx); here are the API,
// its provider and the picker that image fields open.
import { decimal, tr, type TranslationKey } from "@/i18n/use-t.ts";
import { useMutation } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, Copy01, File06, SearchMd, Trash01, UploadCloud02 } from "@untitledui/icons";
import { useFocus } from "./focus";
import { PillOver, usePill } from "./pill";
import { ASSET_MAX_BYTES } from "../../src/asset-limits";
import { isSafeImageUrl } from "@/components/sections-editor/fields/safe-image-url";
import { isImageKey, isVideoKey } from "./asset-utils";
import { DropOutline, useFileDrop } from "./ui/file-drop";
import { SectionBody, SectionHeader } from "./ui/section";
import { useEditor } from "./store";
import { AssetsGallery, MasonrySkeleton } from "./assets-gallery";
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
  /** In the project's VTEX store: listed, not replaced or deleted here. */
  source?: "vtex";
}
export interface AssetPage {
  storage: AssetStorage | null;
  items: Asset[];
  next: string | null;
  /** The project sends its media to its VTEX store (Studio's VTEX media uploads), else to the storage's bucket. */
  vtexMediaUpload?: boolean;
}

/** How the app reaches the site's assets (the Host gives one per transport). */
export interface AssetsApi {
  /** The largest file this transport takes; `upload` refuses a larger one. */
  maxBytes: number;
  list(opts: { cursor?: string | null; search?: string | null }): Promise<AssetPage>;
  upload(file: File, replace?: string | null, signal?: AbortSignal): Promise<{ key: string; publicUrl: string }>;
  remove(key: string): Promise<void>;
}

const Ctx = createContext<AssetsApi | null>(null);
export const AssetsProvider = ({ api, children }: { api: AssetsApi; children: ReactNode }) => <Ctx.Provider value={api}>{children}</Ctx.Provider>;
export const useAssets = () => useContext(Ctx);

export const ACCEPT = "image/*,video/mp4,video/webm,video/quicktime,audio/*,application/pdf,font/woff,font/woff2";
const isImage = (key: string) => /\.(png|jpe?g|gif|webp|avif|svg|ico)$/i.test(key);
const isVideo = (key: string) => /\.(mp4|webm|mov)$/i.test(key);
const fileName = (key: string) => key.split("/").pop()!.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, "");
const sizeOf = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${decimal(n / 1024 / 1024, 1)} MB`);

export function useAssetList(api: AssetsApi, search: string) {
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

/** The upload of a picker, of one or several files. The field owns it, so files dropped on the field start it from the
 * drop. It never rejects: `data` says what was stored and what failed. */
export function useAssetUpload(imagesOnly?: boolean) {
  const api = useAssets();
  const [current, setCurrent] = useState(1);
  const batch = useMutation({
    // Offline, fail at once instead of waiting for the network.
    networkMode: "always",
    mutationFn: async ({ files, several, abort }: { files: File[]; several: boolean; abort: AbortController }) => {
      const keys: string[] = [];
      const failed: { file: File; message: string }[] = [];
      let url = "";
      for (const [i, file] of files.entries()) {
        if (abort.signal.aborted) break;
        setCurrent(i + 1);
        try {
          if (!api) throw new Error(tr("assets.notAvailableHere"));
          const { key, publicUrl } = await api.upload(file, null, abort.signal);
          if (!acceptsUrl(publicUrl, imagesOnly)) throw new Error(tr("assets.addressCantBeUsed"));
          keys.push(key);
          url = publicUrl;
        } catch (e) {
          failed.push({ file, message: e instanceof Error ? e.message : String(e) });
        }
      }
      return { keys, failed, several, url };
    },
  });
  const total = batch.variables?.files.length ?? 0;
  return {
    isPending: batch.isPending,
    data: batch.data,
    label: total > 1 ? tr("assets.uploadingOf", { current, total }) : tr("assets.uploading3"),
    /** `several`: the person selects the file to use, also when a retry sends only one of them. */
    send: (files: File[], several = files.length > 1) => batch.mutate({ files, several, abort: new AbortController() }),
    /** Forget the upload; one that still runs is aborted, and the files not yet sent are skipped. */
    reset: () => {
      batch.variables?.abort.abort();
      batch.reset();
    },
  };
}
export type AssetUpload = ReturnType<typeof useAssetUpload>;

/** A picker that takes only one kind of file: an image field's (`image`), or a site widget's that asks for a video. */
export type AssetOnly = "image" | "video";
const ONLY = {
  image: { keep: isImageKey, mime: "image/", accept: "image/*" },
  video: { keep: isVideoKey, mime: "video/", accept: "video/*" },
} as const;
const TEXT = {
  image: { title: "assets.chooseAnImage", drop: "assets.dropImages", none: "assets.noImagesYet", noneLoaded: "assets.noImagesInTheFilesLoaded", wrongType: "assets.onlyImageFilesAreAcceptedHere", url: "assets.imageUrl" },
  video: { title: "assets.chooseAVideo", drop: "assets.dropVideos", none: "assets.noVideosYet", noneLoaded: "assets.noVideosInTheFilesLoaded", wrongType: "assets.onlyVideoFilesAreAcceptedHere", url: "assets.videoUrl" },
  any: { title: "assets.chooseAFile", drop: "assets.dropFiles", none: "assets.noFilesYet", noneLoaded: "assets.noImagesInTheFilesLoaded", url: "assets.fileUrl" },
} as const satisfies Record<string, Record<string, TranslationKey>>;

/** The files a picker lists: a page of the storage, without what the field can't take. */
export const pickable = (items: Asset[], only?: AssetOnly) => (only ? items.filter((a) => ONLY[only].keep(a.key)) : items);

function Gallery({ api, upload, onPick, compact, only, zone, children }: { api: AssetsApi; /** Takes the dropped files; the gallery itself when absent. */ zone?: HTMLElement | null; upload: AssetUpload; onPick?(a: Asset): void; compact?: boolean; only?: AssetOnly; children?: ReactNode }) {
  const [search, setSearch] = useState("");
  const list = useAssetList(api, search);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Asset | null>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const items = pickable(list.page?.items ?? [], only);
  const input = useRef<HTMLInputElement>(null);
  const text = TEXT[only ?? "any"];

  const send = (files: FileList) => {
    if (upload.isPending) return;
    if (!only) return upload.send(Array.from(files));
    const arr = Array.from(files).filter((f) => f.type.startsWith(ONLY[only].mime));
    if (!arr.length) return void toast.error(tr(TEXT[only].wrongType));
    upload.send(arr);
  };
  const place = zone ?? box;
  const drag = useFileDrop(place, { accepts: !upload.isPending, onFiles: send });
  // Several new files are at the top of the list (newest first), without a search that could hide them.
  useEffect(() => {
    if (!upload.data?.several || !upload.data.keys.length) return;
    if (search) setSearch("");
    else void list.load(null);
  }, [upload.data]);

  const pickFiles = () => input.current?.click();
  const uploadButton = (
    <Button size="sm" onClick={pickFiles} disabled={upload.isPending}>
      <UploadCloud02 size={14} /> {upload.isPending ? upload.label : tr("assets.upload")}
    </Button>
  );
  const header = !compact && <SectionHeader title={tr("editor.assets")} description={tr("assets.description")} actions={list.page?.storage !== null && uploadButton} />;

  if (list.page && !list.page.storage)
    return (
      <>
        {header}
        {children}
        <EmptyWithPrompt title={tr("assets.noAssetStorage")} body={tr("assets.linkTheProjectToItsSite")} docs={[DOCS.assets]} task="Set up asset storage (images and files) for {site}: link the project to its site in deco Studio" />
      </>
    );

  return (
    <div
      ref={setBox}
      className="relative isolate flex min-h-0 flex-1 flex-col"
    >
      {drag && place && createPortal(<DropOutline />, place)}
      {header}
      {compact && (
        <button
          type="button"
          className="mb-5 flex min-h-28 w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-subtle-foreground p-3 text-sm text-muted-foreground transition-colors focus-ring hover:bg-accent hover:text-foreground"
          onClick={pickFiles}
          disabled={upload.isPending}
        >
          {upload.isPending ? <Spinner size="sm" /> : <UploadCloud02 size={20} />}
          <span className="font-medium">{upload.isPending ? upload.label : tr(text.drop)}</span>
        </button>
      )}
      {children}
      {compact && <p className="mb-2 text-sm leading-none font-medium text-muted-foreground">{tr("assets.filesOfThisSite")}</p>}
      <div className={cn("flex items-center gap-2", compact ? "pb-3" : "border-b border-border px-4 py-2")}>
        <div className="relative flex-1">
          <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8" placeholder={tr("assets.searchFiles")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <input
          ref={input}
          type="file"
          multiple
          accept={only ? ONLY[only].accept : ACCEPT}
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) send(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {list.error && list.page && <p className={cn("text-sm text-destructive", compact ? "" : "px-4 pt-3")}>{list.error}</p>}
      <SectionBody
        className={cn(// The padding is room for the borders and the focus rings at the edges, which a box that scrolls cuts.
          compact ? "-m-1 max-h-[calc(max(12rem,100dvh-32rem)+0.5rem)] p-1" : "p-4")}
        error={!list.page && list.error}
        errorTitle={tr("assets.couldntLoadFiles")}
        onRetry={() => void list.load(null)}
        loading={!list.page && list.loading}
        skeleton={<GridSkeleton compact={compact} />}
        empty={
          list.page && !items.length && !list.page.next &&
          (search ? (
            <Empty kind="results" title={tr("assets.noFileMatches")} />
          ) : (
            <Empty kind="none" title={tr(text.none)} body={tr("assets.dropFilesHereOrUseUpload")} actions={[{ label: tr("assets.upload"), primary: true, onClick: pickFiles, disabled: upload.isPending }]} />
          ))
        }
      >
          <ul className={gridClass(compact)}>
            {items.map((a) => (
              <li key={a.key} className={cn("group", CARD, compact && CARD_FOCUS, upload.data?.keys.includes(a.key) && "border-primary")}>
                <button type="button" className={cn("block aspect-square w-full bg-muted", compact && "outline-none")} onClick={() => (onPick ? onPick(a) : window.open(a.publicUrl, "_blank", "noreferrer"))} title={onPick ? tr("assets.useThisFile") : tr("common.open")}>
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
                    <p className="text-[11px] text-muted-foreground">
                      {upload.data?.keys.includes(a.key) && <span className="font-medium text-primary">{tr("assets.new")} · </span>}
                      {sizeOf(a.size)}
                    </p>
                  </div>
                  {!onPick && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={tr("assets.copyUrl")}
                        onClick={() => {
                          void navigator.clipboard.writeText(a.publicUrl);
                          setCopied(a.key);
                          setTimeout(() => setCopied(null), 1200);
                        }}
                      >
                        {copied === a.key ? <Check size={12} /> : <Copy01 size={12} />}
                      </Button>
                      {a.source !== "vtex" && (
                        <Button variant="ghost" size="icon-xs" aria-label={tr("common.delete")} onClick={() => setConfirm(a)}>
                          <Trash01 size={12} />
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        {list.page?.next && !items.length && <p className="text-sm text-muted-foreground">{tr(text.noneLoaded)}</p>}
        {list.page?.next && (
          <Button variant="outline" size="sm" className="mt-4" disabled={list.loading} onClick={() => void list.load(list.page!.next)}>
            {list.loading ? tr("common.loading") : tr("common.loadMore")}
          </Button>
        )}
      </SectionBody>
      <Dialog open={!!confirm} onOpenChange={(v) => !v && setConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tr("assets.delete", { name: confirm ? fileName(confirm.key) : tr("assets.file") })}</DialogTitle>
            <DialogDescription>{tr("assets.theFileIsRemovedFromStorage")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              {tr("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                const a = confirm!;
                setConfirm(null);
                try {
                  await api.remove(a.key);
                } catch (e) {
                  toast.error(tr("assets.couldNotDeleteTheFile"), { description: e instanceof Error ? e.message : String(e) });
                }
                await list.load(null);
              }}
            >
              {tr("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AssetsView() {
  const api = useAssets();
  const { canWrite, linked } = useEditor();
  if (!api)
    return (
      <>
        <SectionHeader title={tr("editor.assets")} description={tr("assets.description")} />
        <Empty kind="setup" title={tr("assets.noAssetsHere")} body={tr("assets.assetsAreNotAvailableInThis")} />
      </>
    );
  // Files are not part of a draft: a link that opened another person's for reading only changes nothing here.
  return <AssetsGallery api={api} canUpload={canWrite || !!linked?.canEdit} />;
}

/** A URL the field takes: an image field refuses what can't be an image's `src`; a file field takes any text. */
export const acceptsUrl = (url: string, imagesOnly?: boolean) => (imagesOnly ? isSafeImageUrl(url) : !!url.trim());

/** The URL of a field, to see, edit or paste. */
function UrlForm({ value, only, onUse }: { value: string; only?: AssetOnly; onUse(url: string): void }) {
  const imagesOnly = only === "image";
  const [url, setUrl] = useState(value);
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="mb-5 flex flex-col gap-2"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        // React bubbles a submit through the portal, to a form the field may be in.
        e.stopPropagation();
        if (acceptsUrl(url, imagesOnly)) onUse(url.trim());
        else setInvalid(true);
      }}
    >
      <Label htmlFor="asset-picker-url" className="text-muted-foreground">
        {tr(TEXT[only ?? "any"].url)}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id="asset-picker-url"
          type="url"
          placeholder="https://..."
          autoComplete="off"
          className="min-w-0 flex-1"
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setUrl(e.target.value);
            setInvalid(false);
          }}
          aria-invalid={invalid}
          aria-describedby={invalid ? "asset-picker-url-error" : undefined}
        />
        <Button type="submit" variant="outline" className="h-9" disabled={!url.trim()}>
          {tr("assets.useUrl")}
        </Button>
      </div>
      {invalid && (
        <p id="asset-picker-url-error" role="alert" className="text-xs text-destructive">
          {tr("assets.thatAddressCantBeUsedAs")}
        </p>
      )}
    </form>
  );
}

/** The picker of image and file fields, and of site widgets: upload a file, give a URL, or choose a file of the site. */
export function AssetPicker({
  open,
  onOpenChange,
  onPick,
  value,
  only,
  upload,
}: {
  open: boolean;
  onOpenChange(v: boolean): void;
  onPick(url: string): void;
  /** The field's URL now. */
  value: string;
  /** Lists and uploads only this kind of file; any file when absent. */
  only?: AssetOnly;
  upload: AssetUpload;
}) {
  const api = useAssets();
  const [asking, setAsking] = useState(false);
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
  const failed = upload.data?.failed ?? [];
  const close = () => {
    upload.reset();
    setAsking(false);
    onOpenChange(false);
  };
  const use = (url: string) => {
    if (url !== value) onPick(url);
    close();
  };
  const dismiss = () => (upload.isPending ? setAsking(true) : close());
  // Not in the mutation's `onSuccess`, which also runs after the form is gone and would write its old value.
  useEffect(() => {
    if (!upload.data) return;
    setAsking(false);
    if (!upload.data.several && upload.data.url) use(upload.data.url);
  }, [upload.data]);
  const urlForm = <UrlForm value={value} only={only} onUse={use} />;
  const phone = usePill() !== null;
  const title = tr(TEXT[only ?? "any"].title);
  const body = (
    <>
      {failed.length > 0 && (
        <div role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
          <span className="min-w-0 break-words">{tr("assets.couldNotUpload", { files: failed.map((f) => `${f.file.name}: ${f.message}`).join(" · ") })}</span>
          <Button variant="outline" size="sm" onClick={() => upload.send(failed.map((f) => f.file), upload.data!.several)}>
            {tr("form.tryAgain")}
          </Button>
        </div>
      )}
      {upload.data?.several && upload.data.keys.length > 0 && (
        <p role="status" className="text-sm">
          {tr("assets.uploadFinished")}
        </p>
      )}
      {/* While files upload, nothing else can be chosen. */}
      <fieldset disabled={upload.isPending} className="contents">
        {open &&
          (api ? (
            <Gallery api={api} upload={upload} compact only={only} zone={phone ? null : dialog} onPick={(a) => use(a.publicUrl)}>
              {urlForm}
            </Gallery>
          ) : (
            urlForm
          ))}
      </fieldset>
    </>
  );
  const ask = (
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("assets.cancelTheUpload")}</AlertDialogTitle>
          <AlertDialogDescription>{tr("assets.alreadyUploadedStay")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("assets.wait")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={close}>
            {tr("assets.cancelUpload")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  if (phone)
    return (
      <PillOver open={open} onClose={dismiss} title={title} back={{ label: tr("common.back"), go: dismiss }} size="tall">
        <div className="flex flex-col gap-4 **:data-[slot=button]:min-h-11 **:data-[slot=input]:h-11">{body}</div>
        {ask}
      </PillOver>
    );
  return (
    <Dialog open={open} onOpenChange={(v) => !v && dismiss()}>
      {/* What scrolls is inside: the outline of a drop is over the whole dialog and stays there. */}
      <DialogContent ref={setDialog} data-fs-editor-asset-picker="" className="block overflow-hidden p-0 sm:max-w-3xl">
        <div className="grid max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto p-6">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{tr("assets.uploadFilesUseAUrl")}</DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>
          <Button variant="outline" onClick={dismiss}>
            {tr("common.cancel")}
          </Button>
        </DialogFooter>
        </div>
        {ask}
      </DialogContent>
    </Dialog>
  );
}

const gridClass = (compact?: boolean) => cn("grid gap-3", compact ? "grid-cols-3 sm:grid-cols-4" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5");
const CARD = "overflow-hidden rounded-lg border border-border bg-card";
/** The card has the ring of its only button: it would cut one drawn inside it. */
const CARD_FOCUS = "outline-offset-2 outline-ring has-[button:focus-visible]:outline-2";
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

const NEVER: AssetsApi = { maxBytes: ASSET_MAX_BYTES, list: () => new Promise(() => {}), upload: () => new Promise(() => {}), remove: () => new Promise(() => {}) };

/** Assets before the site opens: the gallery's header and its loading masonry. On a phone it is the gallery itself, inert
 * and still loading: its header wraps there, and its upload bar floats over the list. */
export function AssetsSkeleton() {
  if (useFocus().on)
    return (
      <div inert className="flex min-h-0 flex-1 flex-col">
        <AssetsGallery api={NEVER} />
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <SectionHeader title={tr("editor.assets")} description={tr("assets.description")} />
      <SectionBody className="px-4 pt-4" loading skeleton={<MasonrySkeleton />} />
    </div>
  );
}
