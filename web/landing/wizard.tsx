// First run, for a person without an organization: a full-screen wizard, one step at a time (org → site → connect
// the repo → open the editor). The step comes from what exists (wizardStep), so leaving and coming back resumes it.
import { tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Progress } from "@decocms/ui/components/progress.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { useCopy } from "@decocms/ui/hooks/use-copy.ts";
import { cn } from "@decocms/ui/lib/utils.ts";
import { ArrowRight, Check, Copy01, LinkExternal01 } from "@untitledui/icons";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { ORG_SLUG_MAX, SITE_SLUG_MAX, slugify } from "../../src/slug";
import { SCHEMA_DOCS_URL, schemaPrompt } from "../editor/empty";
import { TopBar, type HomeOrg, type HomeSite } from "./home";
import { readOnboarding, WIZARD_STEPS, wizardStep, writeOnboarding, type Onboarding } from "./logic";

export function Wizard({
  orgs,
  account,
  loadSites,
  createOrg,
  createSite,
  go,
}: {
  orgs: HomeOrg[];
  account: ReactNode;
  loadSites(org: string): Promise<HomeSite[]>;
  /** The existing create calls (POST /api/orgs, POST /api/:org/sites); they throw with a readable message. */
  createOrg(name: string): Promise<HomeOrg>;
  createSite(org: string, name: string): Promise<HomeSite>;
  go(path: string): void;
}) {
  const [saved, setSaved] = useState<Onboarding>(() => readOnboarding() ?? { org: null, site: null });
  const [sites, setSites] = useState<HomeSite[] | null>(null);
  const [schemaDone, setSchemaDone] = useState(false);
  const org = orgs.find((o) => o.slug === saved.org) ?? (orgs.length === 1 ? orgs[0]! : null);
  useEffect(() => {
    if (!org) return;
    let live = true;
    setSites(null);
    loadSites(org.slug).then(
      (s) => live && setSites(s),
      (e: Error) => {
        if (!live) return;
        toast.error(tr("standalone.couldntLoadTheSites"), { description: e.message });
        setSites([]);
      },
    );
    return () => {
      live = false;
    };
  }, [org?.slug]);
  const save = (v: Onboarding) => {
    writeOnboarding(v);
    setSaved(v);
  };
  const site = saved.site ?? sites?.find((s) => s.site)?.site ?? null;
  const loading = !!org && !saved.site && sites === null;
  const step = wizardStep({ orgs: org ? 1 : 0, sites: sites?.length ?? null, site, schema: schemaDone ? "present" : "unknown" });
  const finish = () => {
    writeOnboarding(null);
    if (org && site) go(`/${org.slug}/${site}/editor`);
  };
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <TopBar account={account}>
        <span className="text-xs text-muted-foreground">
          {tr("wizard.stepOf", { step, total: WIZARD_STEPS.length })}
        </span>
      </TopBar>
      <Progress value={(step - 1) * (100 / (WIZARD_STEPS.length - 1))} className="h-1 rounded-none" aria-label={tr("wizard.stepOf", { step, total: WIZARD_STEPS.length })} />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-lg flex-col gap-8 px-4 py-10 md:py-20">
          <ol className="flex items-center justify-between gap-1 text-xs" aria-label={tr("wizard.steps")}>
            {WIZARD_STEPS.map((label, i) => {
              const n = i + 1;
              const done = n < step;
              return (
                <li key={label} className={cn("flex min-w-0 items-center gap-1.5", n === step ? "font-medium text-foreground" : "text-muted-foreground")} aria-current={n === step ? "step" : undefined}>
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border text-2xs",
                      done ? "border-transparent bg-success text-success-foreground" : n === step ? "border-foreground text-foreground" : "border-border",
                    )}
                  >
                    {done ? <Check size={11} /> : n}
                  </span>
                  <span className={cn("truncate", n !== step && "hidden sm:inline")}>{tr(label)}</span>
                </li>
              );
            })}
          </ol>
          {loading ? (
            <div className="flex flex-col gap-3" aria-label={tr("ui.loading")}>
              <Skeleton className="h-7 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : step === 1 ? (
            <NameStep
              key="org"
              title={tr("wizard.createOrganization")}
              body={tr("wizard.organizationHolds")}
              label={tr("wizard.organizationName")}
              placeholder="Acme"
              max={ORG_SLUG_MAX}
              prefix="editor.decocms.com/"
              submit={async (name) => {
                const o = await createOrg(name);
                save({ org: o.slug, site: null });
              }}
            />
          ) : step === 2 ? (
            <NameStep
              key="site"
              title={tr("wizard.createFirstSite")}
              body={tr("wizard.newProjectIn", { name: org?.name ?? tr("wizard.yourOrganization") })}
              label={tr("wizard.siteName")}
              placeholder="Acme Store"
              max={SITE_SLUG_MAX}
              prefix={`editor.decocms.com/${org?.slug ?? ""}/`}
              submit={async (name) => {
                const s = await createSite(org!.slug, name);
                save({ org: org!.slug, site: s.site });
              }}
            />
          ) : step === 3 ? (
            <ConnectStep org={org!.slug} site={site!} onDone={() => setSchemaDone(true)} onSkip={finish} />
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <h1 className="text-2xl font-semibold tracking-tight">{tr("wizard.allSet")}</h1>
                <p className="text-sm text-muted-foreground">
                  {tr("wizard.openInEditor", { site: site ?? "" })}
                </p>
              </div>
              <Button size="lg" onClick={finish} className="self-start">
                {tr("wizard.openTheEditor")} <ArrowRight size={16} />
              </Button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function NameStep({
  title,
  body,
  label,
  placeholder,
  max,
  prefix,
  submit,
}: {
  title: string;
  body: string;
  label: string;
  placeholder: string;
  max: number;
  prefix: string;
  submit(name: string): Promise<void>;
}) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const slug = slugify(name, max);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || pending) return;
    setPending(true);
    try {
      await submit(name.trim());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tr("wizard.wentWrong"));
      setPending(false);
    }
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{body}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="wizard-name" className="text-xs font-medium text-muted-foreground">
          {label}
        </label>
        <Input id="wizard-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={placeholder} maxLength={255} autoFocus disabled={pending} />
        <p className="truncate text-xs text-muted-foreground" aria-live="polite">
          URL: {prefix}
          <span className="font-mono text-foreground">{slug || "…"}</span>
        </p>
      </div>
      <Button type="submit" size="lg" disabled={!name.trim() || pending} className="self-start">
        {pending ? (
          <>
            <Spinner className="size-3.5" /> {tr("common.creating")}
          </>
        ) : (
          <>
            {tr("wizard.continue")} <ArrowRight size={16} />
          </>
        )}
      </Button>
    </form>
  );
}

function ConnectStep({ org, site, onDone, onSkip }: { org: string; site: string; onDone(): void; onSkip(): void }) {
  const { handleCopy, copied } = useCopy();
  const prompt = schemaPrompt(org, site);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold tracking-tight">{tr("wizard.connectRepository")}</h1>
        <p className="text-sm text-muted-foreground">
          {tr("wizard.pasteThis")} {tr("wizard.itInstalls")} <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">@decocms/blocks</code>, {tr("wizard.sets")}{" "}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">DECO_SITE={site}</code> {tr("wizard.andRuns")} <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">deco schema push</code>.
        </p>
      </div>
      <div className="relative rounded-xl border border-border bg-muted/40">
        <pre className="max-h-64 overflow-auto p-4 pr-24 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">{prompt}</pre>
        <Button size="sm" variant="outline" className="absolute top-2 right-2" onClick={() => void handleCopy(prompt).catch(() => toast.error(tr("wizard.couldntCopy")))}>
          {copied ? <Check size={14} /> : <Copy01 size={14} />} {copied ? tr("common.copied") : tr("common.copy")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="lg" onClick={onDone}>
          {tr("wizard.pushedTheSchema")} <ArrowRight size={16} />
        </Button>
        <Button size="lg" variant="ghost" asChild>
          <a href={`${SCHEMA_DOCS_URL}#publishing-the-schema`} target="_blank" rel="noreferrer">
            {tr("empty.readTheDocs")} <LinkExternal01 size={14} />
          </a>
        </Button>
        <button type="button" onClick={onSkip} className="ml-auto text-sm text-muted-foreground underline-offset-2 hover:underline">
          {tr("wizard.skip")}
        </button>
      </div>
    </div>
  );
}
