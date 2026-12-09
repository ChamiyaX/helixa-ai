import type { Metadata } from "next";
import { loadGlobalBehavior } from "../data";
import { InstructionsManager } from "./manager";

export const metadata: Metadata = { title: "Custom instructions · Global AI Behavior" };

export default async function InstructionsPage() {
  const b = await loadGlobalBehavior("/admin/ai-behavior/instructions");
  return <InstructionsManager instructions={b.instructions} version={b.version} />;
}
