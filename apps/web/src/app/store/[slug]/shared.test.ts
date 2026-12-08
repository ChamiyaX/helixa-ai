import { describe, expect, it } from "vitest";
import { catalogCategories, filterProducts, refusalMessage, type CatalogProduct } from "./shared";

const product = (patch: Partial<CatalogProduct>): CatalogProduct => ({
  id: "p",
  name: "Product",
  description: "",
  price: 100,
  compare_at_price: null,
  featured: false,
  category: null,
  images: [],
  available: null,
  options: [],
  ...patch,
});
const products = [
  product({ id: "1", name: "Blue Mug", description: "Ceramic, 300 ml", category: "Kitchen" }),
  product({
    id: "2",
    name: "Red Shirt",
    category: "Clothing",
    options: [{ id: "o", name: "Large", price: 100, available: 2 }],
  }),
  product({ id: "3", name: "Sticker" }),
];
const ids = (list: CatalogProduct[]) => list.map((p) => p.id);

describe("filterProducts", () => {
  it("returns everything when nothing is asked", () => {
    expect(ids(filterProducts(products, "", ""))).toEqual(["1", "2", "3"]);
    expect(ids(filterProducts(products, "   ", ""))).toEqual(["1", "2", "3"]);
  });
  it("matches the name, description, category and option names, ignoring case", () => {
    expect(ids(filterProducts(products, "MUG", ""))).toEqual(["1"]);
    expect(ids(filterProducts(products, "ceramic", ""))).toEqual(["1"]);
    expect(ids(filterProducts(products, "clothing", ""))).toEqual(["2"]);
    expect(ids(filterProducts(products, "large", ""))).toEqual(["2"]);
  });
  it("needs every word to appear", () => {
    expect(ids(filterProducts(products, "blue mug", ""))).toEqual(["1"]);
    expect(ids(filterProducts(products, "blue shirt", ""))).toEqual([]);
  });
  it("filters by category, alone or with words", () => {
    expect(ids(filterProducts(products, "", "Kitchen"))).toEqual(["1"]);
    expect(ids(filterProducts(products, "shirt", "Kitchen"))).toEqual([]);
    expect(ids(filterProducts(products, "", "Nothing"))).toEqual([]);
  });
  it("treats special characters as plain text", () => {
    expect(ids(filterProducts(products, ".*", ""))).toEqual([]);
    expect(ids(filterProducts(products, "300 ml", ""))).toEqual(["1"]);
  });
});

describe("catalogCategories", () => {
  it("lists each category once, sorted, without empty ones", () => {
    expect(catalogCategories([...products, product({ category: "Kitchen" })])).toEqual([
      "Clothing",
      "Kitchen",
    ]);
  });
});

describe("refusalMessage", () => {
  it("names the product and what is left", () => {
    expect(refusalMessage({ code: "stock", product: "Mug", available: 2 })).toContain(
      "Only 2 of Mug",
    );
    expect(refusalMessage({ code: "stock", product: "Mug", available: 0 })).toContain(
      "out of stock",
    );
  });
  it("has a sentence for an unknown reason", () => {
    expect(refusalMessage({ code: "???" })).toBe("Something went wrong. Please try again.");
  });
});
