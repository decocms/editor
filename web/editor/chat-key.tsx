// The indicator of this tab's draft key (web/handoff.ts RelayDesk, src/cms/draft-keys.ts): while the chat next to the
// editor in deco Studio may change the open draft through it, the person sees it, and can turn it off (the key ends at
// once) or on again. Only the MCP app's editor has a key; elsewhere nothing shows.
import { useSyncExternalStore } from "react";
import { MessageChatCircle } from "@untitledui/icons";
import { cn } from "@decocms/ui/lib/utils.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { tr } from "@/i18n/use-t.ts";
import { useEditor } from "./store";
import { Tile } from "./pill";

/** The key's state: "on", "off" (the person turned it off) or null (no key: nothing to show). */
function useChatKeyShown(): "on" | "off" | null {
  const desk = useEditor().relay;
  const state = useSyncExternalStore(desk.onChatKey, desk.chatKey, desk.chatKey);
  // On only once the server signed the key (a socket bound it): before that the chat has no key.
  return state.kind === "none" || (state.kind === "on" && !state.key.mac) ? null : state.kind;
}

/** In the top bar, before the draft: a small pill that says the chat can edit this draft, with a menu to turn it off. */
export function ChatKeyPill() {
  const desk = useEditor().relay;
  const shown = useChatKeyShown();
  if (!shown) return null;
  const on = shown === "on";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-semibold whitespace-nowrap outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent",
          !on && "text-muted-foreground",
        )}
        aria-label={tr(on ? "chatKey.on" : "chatKey.off")}
        data-testid="chat-key"
      >
        <MessageChatCircle size={14} className={cn("shrink-0", on ? "text-foreground" : "text-muted-foreground")} />
        <span className="max-lg:hidden">{tr(on ? "chatKey.on" : "chatKey.off")}</span>
        {on && <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="flex flex-col gap-1 font-normal">
          <span className="font-semibold">{tr(on ? "chatKey.on" : "chatKey.off")}</span>
          <span className="text-xs text-muted-foreground">{tr(on ? "chatKey.onDetail" : "chatKey.offDetail")}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => desk.setOff(on)}>{tr(on ? "chatKey.turnOff" : "chatKey.turnOn")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** In the phone's menu: the same state as a tile; a tap turns it off or on. */
export function ChatKeyTile({ onDone }: { onDone(): void }) {
  const desk = useEditor().relay;
  const shown = useChatKeyShown();
  if (!shown) return null;
  const on = shown === "on";
  return (
    <Tile
      icon={MessageChatCircle}
      label={tr(on ? "chatKey.tileOn" : "chatKey.tileOff")}
      onClick={() => {
        desk.setOff(on);
        onDone();
      }}
    />
  );
}
