import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Signs the user out. Pass `className="w-full"` to fill its container (the sidebar). */
export function SignOutButton({ className }: { className?: string }) {
  const full = className?.includes("w-full");
  return (
    <form action="/auth/sign-out" method="post" className={cn(full && "w-full")}>
      <Button type="submit" variant={full ? "outline" : "ghost"} size="sm" className={className}>
        <LogOut className="size-4" aria-hidden />
        Sign out
      </Button>
    </form>
  );
}
