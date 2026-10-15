import { vi } from "vitest";

// `server-only` lève hors d'un bundle React Server : neutralisé pour les tests.
vi.mock("server-only", () => ({}));
