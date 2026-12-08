export const ORDER_STATUS_BADGE: Record<
  string,
  "default" | "neutral" | "success" | "warning" | "danger"
> = {
  pending: "warning",
  confirmed: "default",
  processing: "default",
  ready_to_ship: "default",
  shipped: "default",
  delivered: "success",
  cancelled: "danger",
};
