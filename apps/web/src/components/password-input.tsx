"use client";

import { Check, Circle, Eye, EyeOff } from "lucide-react";
import { useId, useState, type InputHTMLAttributes } from "react";
import { PASSWORD_MAX_LENGTH, PASSWORD_RULES } from "@helixa/core/schemas";
import { Input } from "@/components/ui/form-controls";
import { cn } from "@/lib/utils";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange" | "value"> & {
  id: string;
  name: string;
  /** Show the password rules under the field and tick them off while the person types. */
  showRules?: boolean;
  /** Ids of other help text to read out with the field (e.g. its error). */
  describedBy?: string;
  onValueChange?: (value: string) => void;
};

/**
 * A password field with a Show/Hide button and, for a new password, a live
 * checklist of the rules (the same rules the server checks).
 */
export function PasswordInput({
  id,
  showRules = false,
  describedBy,
  onValueChange,
  className,
  ...props
}: Props) {
  const [value, setValue] = useState("");
  const [visible, setVisible] = useState(false);
  const rulesId = useId();
  const met = PASSWORD_RULES.map((r) => r.test(value));
  const done = met.filter(Boolean).length;

  return (
    <div className="space-y-2">
      <div className="relative">
        <Input
          {...props}
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          maxLength={PASSWORD_MAX_LENGTH}
          onChange={(e) => {
            setValue(e.target.value);
            onValueChange?.(e.target.value);
          }}
          aria-describedby={
            [showRules ? rulesId : null, describedBy].filter(Boolean).join(" ") || undefined
          }
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className={cn("pr-16", className)}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-controls={id}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex items-center gap-1 rounded-r-lg px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          {visible ? (
            <EyeOff className="size-3.5" aria-hidden />
          ) : (
            <Eye className="size-3.5" aria-hidden />
          )}
          {visible ? "Hide" : "Show"}
        </button>
      </div>

      {showRules ? (
        <div id={rulesId} data-testid="password-rules" className="space-y-1.5">
          <div
            className="flex h-1 gap-1"
            role="meter"
            aria-label="Rules met"
            aria-valuemin={0}
            aria-valuemax={PASSWORD_RULES.length}
            aria-valuenow={done}
          >
            {PASSWORD_RULES.map((r, i) => (
              <span
                key={r.id}
                className={cn(
                  "h-full flex-1 rounded-full transition-colors duration-300",
                  i < done
                    ? done === PASSWORD_RULES.length
                      ? "bg-success"
                      : "bg-accent"
                    : "bg-border",
                )}
              />
            ))}
          </div>
          <ul className="grid gap-1 text-xs sm:grid-cols-2" aria-live="polite">
            {PASSWORD_RULES.map((r, i) => (
              <li
                key={r.id}
                data-met={met[i] ? "true" : "false"}
                className={cn(
                  "flex items-center gap-1.5 transition-colors",
                  met[i] ? "text-success" : "text-muted-foreground",
                )}
              >
                {met[i] ? (
                  <Check className="size-3.5 shrink-0" aria-hidden />
                ) : (
                  <Circle className="size-3 shrink-0" aria-hidden />
                )}
                <span>
                  {r.label}
                  <span className="sr-only">{met[i] ? " (done)" : " (not yet)"}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
