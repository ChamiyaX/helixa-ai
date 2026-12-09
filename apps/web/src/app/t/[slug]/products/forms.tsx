"use client";

import { useActionState, useState } from "react";
import {
  PRODUCT_STATUS_LABELS,
  PRODUCT_STATUSES,
  STOCK_ADJUSTMENTS,
  STOCK_MOVEMENT_LABELS,
} from "@helixa/core/commerce";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { fieldError, FormMessage, SubmitButton, submitKeepingValues } from "@/components/shared";
import {
  addProductImageAction,
  adjustStockAction,
  deleteProductAction,
  removeProductImageAction,
  saveCategoryAction,
  saveProductAction,
  saveVariantAction,
} from "./actions";

const textareaClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent aria-invalid:border-destructive";
const checkboxClass = "size-4 accent-[var(--color-primary)]";

export type ProductFormValues = {
  id: string;
  name: string;
  description: string;
  sku: string | null;
  price: number;
  cost_price: number | null;
  compare_at_price: number | null;
  category_id: string | null;
  status: string;
  featured: boolean;
  track_inventory: boolean;
  low_stock_threshold: number;
};

export function ProductForm({
  slug,
  currency,
  categories,
  product,
}: {
  slug: string;
  currency: string;
  categories: { id: string; name: string }[];
  product?: ProductFormValues;
}) {
  const [state, action, pending] = useActionState(saveProductAction, null);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4" data-testid="product-form">
      <input type="hidden" name="slug" value={slug} />
      {product ? <input type="hidden" name="productId" value={product.id} /> : null}
      <Field id="name" label="Name" error={fieldError(state, "name")}>
        <Input id="name" name="name" defaultValue={product?.name} maxLength={120} required />
      </Field>
      <Field id="description" label="Description" error={fieldError(state, "description")}>
        <textarea
          id="description"
          name="description"
          rows={3}
          maxLength={4000}
          defaultValue={product?.description}
          className={textareaClass}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="price" label={`Price (${currency})`} error={fieldError(state, "price")}>
          <Input
            id="price"
            name="price"
            inputMode="decimal"
            defaultValue={product?.price ?? ""}
            required
          />
        </Field>
        <Field
          id="compareAtPrice"
          label="Compare-at price"
          hint="Optional. Shown crossed out."
          error={fieldError(state, "compareAtPrice")}
        >
          <Input
            id="compareAtPrice"
            name="compareAtPrice"
            inputMode="decimal"
            defaultValue={product?.compare_at_price ?? ""}
          />
        </Field>
        <Field
          id="costPrice"
          label="Cost price"
          hint="Optional. Only your team sees this."
          error={fieldError(state, "costPrice")}
        >
          <Input
            id="costPrice"
            name="costPrice"
            inputMode="decimal"
            defaultValue={product?.cost_price ?? ""}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="sku" label="SKU" hint="Optional." error={fieldError(state, "sku")}>
          <Input id="sku" name="sku" defaultValue={product?.sku ?? ""} maxLength={64} />
        </Field>
        <Field id="categoryId" label="Category">
          <Select id="categoryId" name="categoryId" defaultValue={product?.category_id ?? ""}>
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="status" label="Status" hint="Only active products can be ordered.">
          <Select id="status" name="status" defaultValue={product?.status ?? "active"}>
            {PRODUCT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {PRODUCT_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="trackInventory"
            defaultChecked={product?.track_inventory ?? true}
            className={checkboxClass}
          />
          Track stock for this product
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="featured"
            defaultChecked={product?.featured ?? false}
            className={checkboxClass}
          />
          Featured
        </label>
        <Field
          id="lowStockThreshold"
          label="Low-stock warning at"
          error={fieldError(state, "lowStockThreshold")}
        >
          <Input
            id="lowStockThreshold"
            name="lowStockThreshold"
            inputMode="numeric"
            defaultValue={product?.low_stock_threshold ?? 0}
          />
        </Field>
      </div>
      <FormMessage state={state} />
      <SubmitButton disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : product ? "Save product" : "Add product"}
      </SubmitButton>
    </form>
  );
}

export function VariantForm({
  slug,
  productId,
  variant,
}: {
  slug: string;
  productId: string;
  variant?: {
    id: string;
    name: string;
    sku: string | null;
    price_override: number | null;
    active: boolean;
  };
}) {
  const [state, action] = useActionState(saveVariantAction, null);
  const suffix = variant?.id ?? "new";
  return (
    <form
      action={action}
      className="space-y-2"
      data-testid={variant ? "variant-form" : "variant-add"}
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="productId" value={productId} />
      {variant ? <input type="hidden" name="variantId" value={variant.id} /> : null}
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-40">
          <Field id={`vname-${suffix}`} label="Option">
            <Input
              id={`vname-${suffix}`}
              name="name"
              placeholder="e.g. M / Blue"
              defaultValue={variant?.name}
              maxLength={80}
              required
            />
          </Field>
        </div>
        <div className="w-32">
          <Field id={`vsku-${suffix}`} label="SKU">
            <Input
              id={`vsku-${suffix}`}
              name="sku"
              defaultValue={variant?.sku ?? ""}
              maxLength={64}
            />
          </Field>
        </div>
        <div className="w-36">
          <Field id={`vprice-${suffix}`} label="Own price">
            <Input
              id={`vprice-${suffix}`}
              name="priceOverride"
              inputMode="decimal"
              placeholder="Same as product"
              defaultValue={variant?.price_override ?? ""}
            />
          </Field>
        </div>
        {variant ? (
          <label className="flex h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="active"
              defaultChecked={variant.active}
              className={checkboxClass}
            />
            Available
          </label>
        ) : null}
        <SubmitButton variant="outline" pendingText="…">
          {variant ? "Save" : "Add option"}
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function StockForm({
  slug,
  productId,
  inventoryId,
  label,
}: {
  slug: string;
  productId: string;
  inventoryId: string;
  label: string;
}) {
  const [state, action] = useActionState(adjustStockAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="stock-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="inventoryId" value={inventoryId} />
      <div className="flex flex-wrap items-center gap-2">
        <Select
          name="kind"
          defaultValue="stock_in"
          aria-label={`Change for ${label}`}
          className="w-44"
        >
          {STOCK_ADJUSTMENTS.map((k) => (
            <option key={k} value={k}>
              {k === "correction" ? "Set the count to" : STOCK_MOVEMENT_LABELS[k]}
            </option>
          ))}
        </Select>
        <Input
          name="quantity"
          inputMode="numeric"
          placeholder="Qty"
          aria-label={`Quantity for ${label}`}
          className="w-24"
          required
        />
        <Input
          name="reason"
          placeholder="Reason (optional)"
          aria-label={`Reason for ${label}`}
          maxLength={300}
          className="w-56"
        />
        <SubmitButton variant="outline" pendingText="…">
          Update
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function CategoryForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(saveCategoryAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="category-form">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex items-center gap-2">
        <Input
          name="name"
          placeholder="New category"
          aria-label="New category"
          maxLength={60}
          required
          className="w-56"
        />
        <SubmitButton variant="outline" pendingText="…">
          Add category
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function ProductImageForm({ slug, productId }: { slug: string; productId: string }) {
  const [state, action] = useActionState(addProductImageAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="image-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="productId" value={productId} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-72">
          <Field id="image-file" label="Picture (JPEG, PNG or WebP, up to 5 MB)">
            <Input
              id="image-file"
              name="file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              required
            />
          </Field>
        </div>
        <div className="w-64">
          <Field id="image-alt" label="Description (optional)">
            <Input id="image-alt" name="alt" maxLength={200} placeholder="e.g. Blue mug, front" />
          </Field>
        </div>
        <SubmitButton variant="outline" pendingText="Uploading…">
          Add picture
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function RemoveImageForm({
  slug,
  productId,
  imageId,
}: {
  slug: string;
  productId: string;
  imageId: string;
}) {
  const [state, action] = useActionState(removeProductImageAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="imageId" value={imageId} />
      <SubmitButton variant="outline" size="sm" pendingText="Removing…">
        Remove
      </SubmitButton>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}

/** Two-step delete: the first click asks for confirmation; nothing is deleted until then. */
export function DeleteProductForm({
  slug,
  productId,
  productName,
}: {
  slug: string;
  productId: string;
  productName: string;
}) {
  const [state, action] = useActionState(deleteProductAction, null);
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <div className="space-y-2">
        <FormMessage state={state} />
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="rounded-md border border-destructive/50 px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10"
        >
          Delete product
        </button>
      </div>
    );
  }
  return (
    <form
      action={action}
      role="alertdialog"
      aria-labelledby="delete-product-title"
      className="space-y-3 rounded-md border border-destructive/50 p-3"
      data-testid="delete-product-confirm"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="confirm" value="delete" />
      <p id="delete-product-title" className="text-sm">
        Delete <strong>{productName}</strong> permanently, with its options, pictures and stock
        history? Past orders keep their own copy of the item. This cannot be undone.
      </p>
      <FormMessage state={state} />
      <div className="flex gap-2">
        <SubmitButton variant="destructive" size="sm" pendingText="Deleting…">
          Yes, delete permanently
        </SubmitButton>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="rounded-md px-3 py-1.5 text-sm hover:bg-muted"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
