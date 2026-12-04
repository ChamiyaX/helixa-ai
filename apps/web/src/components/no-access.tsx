import { EmptyState } from "@/components/ui/feedback";

export function NoAccess() {
  return (
    <EmptyState
      title="You do not have access to this page"
      description="Ask a workspace owner or admin if you need access."
    />
  );
}
