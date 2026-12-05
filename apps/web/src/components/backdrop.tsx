/**
 * Ambient background shared by every page: the slow maroon and gold glows of
 * helacode.lk. Purely decorative (aria-hidden, no pointer events); motion stops
 * for people who prefer reduced motion (globals.css).
 */
export function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div className="absolute top-[6%] left-[28%] size-[42rem] animate-glow rounded-full bg-primary/25 blur-[140px]" />
      <div className="absolute top-[88%] left-[88%] size-[36rem] animate-glow rounded-full bg-accent/10 blur-[150px] [animation-delay:-4s]" />
      <div className="absolute inset-0 animate-float bg-[radial-gradient(rgb(247_243_238/0.05)_1px,transparent_1px)] [background-size:28px_28px] [mask-image:radial-gradient(ellipse_at_top,black_20%,transparent_75%)]" />
    </div>
  );
}
