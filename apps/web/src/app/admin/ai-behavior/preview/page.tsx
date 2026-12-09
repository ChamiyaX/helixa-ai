import type { Metadata } from "next";
import { loadGlobalBehavior } from "../data";
import { BehaviorPreview } from "./preview";

export const metadata: Metadata = { title: "Preview · Global AI Behavior" };

export default async function PreviewPage() {
  const b = await loadGlobalBehavior("/admin/ai-behavior/preview");
  return <BehaviorPreview version={b.version} />;
}
