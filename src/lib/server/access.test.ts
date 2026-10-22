import { afterEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { appUser } from "@/lib/db/schema";
import { configuredAdmins, isConfiguredAdmin, resolveRole } from "./access";

describe("accès à l'application", () => {
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
  });

  it("sans ligne ni configuration : aucun accès", async () => {
    expect(await resolveRole("inconnu@bios-expertise.com")).toBeNull();
  });

  it("lit le rôle en base sans tenir compte de la casse, et la révocation retire l'accès", async () => {
    const db = await getDb();
    await db.insert(appUser).values({
      email: "lecteur@bios-expertise.com",
      role: "viewer",
      createdBy: "test",
      updatedBy: "test",
    });
    expect(await resolveRole("Lecteur@Bios-Expertise.com")).toBe("viewer");
    await db.delete(appUser);
    expect(await resolveRole("lecteur@bios-expertise.com")).toBeNull();
  });

  it("un rôle inconnu en base ne donne aucun accès", async () => {
    const db = await getDb();
    await db
      .insert(appUser)
      .values({ email: "x@bios-expertise.com", role: "root", createdBy: "t", updatedBy: "t" });
    expect(await resolveRole("x@bios-expertise.com")).toBeNull();
    await db.delete(appUser);
  });

  it("les administrateurs de configuration gardent l'accès même sans ligne", async () => {
    process.env.ADMIN_EMAILS = "Chef@bios-expertise.com; autre@bios-expertise.com";
    expect(configuredAdmins()).toEqual(["chef@bios-expertise.com", "autre@bios-expertise.com"]);
    expect(isConfiguredAdmin("CHEF@bios-expertise.com")).toBe(true);
    expect(await resolveRole("chef@bios-expertise.com")).toBe("admin");
  });
});
