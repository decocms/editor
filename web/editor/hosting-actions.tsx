// What changes the variables of the live site, or publishes it: the same questions and the same writes on a phone (the
// drawer of web/editor/phone-hosting.tsx) and on a wide screen (the dialogs of web/editor/hosting.tsx).
import { tr } from "@/i18n/use-t.ts";
import type { HostingGet } from "./build-logs";
import { deploysNext, removeVar, sameVar, toEnv, upsertVar, varError, type Deployment, type DeployEvent, type EnvVar } from "./hosting-data";
import { Ask, type Question } from "./ui/ask";

export type HostingQuestion = Question & { yes(): void };
/** Changes something, says `ok` and reads the page again. It throws what went wrong. */
export type HostingWrite = (method: "PUT" | "POST" | "DELETE", path: string, body: unknown, ok: string) => Promise<void>;

/** The variable is not what the person saw. `ask` puts the question. */
export class Changed extends Error {
  constructor(readonly ask: () => void) {
    super(tr("hosting.notSavedSomeoneChangedIt"));
  }
}

/** Before a form with a text closes. */
export const discardQuestion = (yes: () => void): HostingQuestion => ({ title: tr("hosting.discardWhatYouTyped"), text: tr("hosting.itIsNotSaved"), action: tr("publishDialog.discard"), destructive: true, yes });

/** `act` runs a change, and says how it goes: `doing` meanwhile, and what it throws. For a `Changed` it calls `ask`. */
export function varActions({ get, write, ask, act }: { get: HostingGet; write: HostingWrite; ask(q: HostingQuestion): void; act(doing: string, change: () => Promise<void>): Promise<void> }) {
  /** The list of the variables is saved whole. It is read again first: the page can be hours old, and an old list would
   * take away what a colleague added. */
  const changeVars = async (change: (vars: EnvVar[]) => EnvVar[], ok: string) => write("PUT", "env", { vars: change(toEnv(await get("env")).vars) }, ok);

  /** `was`: the variable as the form, or the drawer, showed it. When the list says another thing now, a colleague changed
   * it: the person says whose value stays. A yes goes the same way, from what the list said. */
  const saveVar = (next: EnvVar, was?: EnvVar) =>
    act(tr("common.saving"), () =>
      changeVars(
        (vars) => {
          const theirs = was && vars.find((v) => sameVar(v, was));
          if (was && theirs?.value !== was.value && theirs?.value !== next.value)
            throw new Changed(() =>
              ask({
                title: tr(theirs ? "hosting.changedMeanwhile" : "hosting.deletedMeanwhile", { name: was.name }),
                text: theirs ? (
                  <>
                    {tr("hosting.someoneChangedIt")}
                    <span className="mt-2 line-clamp-4 font-mono whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{theirs.value || tr("hosting.empty")}</span>
                  </>
                ) : (
                  tr("hosting.someoneDeletedIt")
                ),
                action: tr(theirs ? "hosting.saveMine" : "hosting.addItAgain"),
                yes: () => void saveVar(next, theirs),
              }),
            );
          const invalid = varError(vars, next, was);
          if (invalid) throw new Error(invalid);
          return upsertVar(vars, next, was);
        },
        tr("hosting.savedItAppliesOnTheNext", { name: next.name }),
      ),
    );
  const deleteVar = (v: EnvVar, changed = false) =>
    ask({
      title: tr(changed ? "hosting.changedMeanwhile" : "hosting.delete", { name: v.name }),
      text: [changed && tr("hosting.someoneChangedItDelete"), tr("hosting.theVariableIsRemovedFromThe", { scope: v.scope })].filter(Boolean).join(" "),
      action: tr("common.delete"),
      destructive: true,
      yes: () =>
        void act(tr("hosting.deleting"), () =>
          changeVars(
            (vars) => {
              const theirs = vars.find((x) => sameVar(x, v));
              if (theirs && theirs.value !== v.value) throw new Changed(() => deleteVar(theirs, true));
              return removeVar(vars, v);
            },
            tr("hosting.deleted", { name: v.name }),
          ),
        ),
    });
  return { saveVar, deleteVar };
}

/** Asks before a deploy of the whole site. It says which code goes live: not always the one that is. */
export function AskDeploy({ open, deployments, history, backTo, onClose, onYes }: { open: boolean; backTo?: Question["backTo"]; deployments: Deployment[]; history: DeployEvent[]; onClose(): void; onYes(): void }) {
  const next = deploysNext(deployments, history);
  const text = next
    ? [tr("hosting.theLiveCodeIsPublishedAgain", { commit: next.commit }), next.build && tr(next.build === "failed" ? "hosting.theLastBuildFailed" : "hosting.aBuildIsRunning"), next.live && tr("hosting.liveNow", { commit: next.live })].filter(Boolean).join(" ")
    : tr("hosting.theCodeOfTheSiteGoesLive");
  return <Ask question={open ? { title: tr(next ? "hosting.redeployTheSite" : "hosting.deployTheSite"), text, action: tr(next ? "hosting.redeploy" : "hosting.deploy"), backTo } : null} onClose={onClose} onYes={onYes} />;
}
/** The write of that deploy. */
export const deploy = (write: HostingWrite) => write("POST", "deploy", { mode: "current" }, tr("hosting.redeployStarted"));
