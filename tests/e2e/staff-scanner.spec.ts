import { expect, test } from "@playwright/test";
import { createMerchant, enrollCustomer, origin, randomizeClientIp, unique } from "./helpers";

test("scanner auth : la page et l'API refusent une session absente", async ({ page, request }) => {
  await page.goto("/s");
  await expect(page).toHaveURL(/\/login$/);

  const response = await request.post("/api/scan", {
    headers: { origin },
    data: { token: `LOY1:${"A".repeat(20)}` },
  });
  expect(response.status()).toBe(401);
  await expect(response.json()).resolves.toMatchObject({ error: "UNAUTHORIZED" });
});

test("équipe pilote : un Owner crée un Employé scanner qui se connecte et crédite une carte", async ({ page }) => {
  test.setTimeout(60_000);
  await createMerchant(page, "staff-scanner");
  const { shortCode } = await enrollCustomer(
    page,
    "Client test caisse",
    `${unique("staff-card")}@example.com`,
  );

  const employeeEmail = `${unique("staff-scanner")}@example.com`;
  const employeePassword = "Password-test-123!";
  await page.goto("/dashboard/employees");
  await page.getByLabel("Email").fill(employeeEmail);
  await page.getByLabel("Mot de passe temporaire").fill(employeePassword);
  await page.getByLabel("Rôle").selectOption("EMPLOYEE");
  await page.getByRole("button", { name: "Créer l’accès" }).click();
  // Première création d'accès : compilation de /api/employees et hash bcrypt.
  await expect(page.getByText("Accès créé.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("row", { name: new RegExp(employeeEmail) })).toContainText("Employé");

  // Le poste Owner et le téléphone caisse sont deux sessions indépendantes :
  // la connexion Employé ne doit ni réutiliser ni révoquer le cookie Owner.
  const employeeContext = await page.context().browser()!.newContext();
  const employeePage = await employeeContext.newPage();
  try {
    await randomizeClientIp(employeePage);
    await employeePage.goto("/login");
    await employeePage.getByLabel("Email").fill(employeeEmail);
    await employeePage.getByLabel("Mot de passe").fill(employeePassword);
    await employeePage.getByRole("button", { name: "Se connecter" }).click();
    await expect(employeePage).toHaveURL(/\/s$/);

    // Chromium CI n'a pas de caméra. Le refus simulé doit conserver le parcours
    // caisse manuel, puis l'Employé doit pouvoir scanner/créditer sans droits admin.
    await employeePage.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          throw new DOMException("No camera in CI", "NotFoundError");
        },
      });
    });
    await employeePage.goto("/s");
    await expect(employeePage.getByText("Aucune caméra disponible")).toBeVisible();
    async function lookup(balance: number) {
      await employeePage.getByPlaceholder("Code court ou email").fill(shortCode);
      await employeePage.getByRole("button", { name: "Chercher" }).click();
      await expect(employeePage.getByText(`${balance} / 10 tampons`)).toBeVisible({ timeout: 15_000 });
    }
    await lookup(0);
    // Observer la confirmation dès son apparition avant le retour automatique au scanner.
    const confirmation = employeePage.waitForFunction(() => {
      const title = document.querySelector('[data-tone="success"] strong');
      return title?.textContent === "+1 validé" && title.checkVisibility();
    }, undefined, { timeout: 15_000 });
    await Promise.all([
      confirmation,
      employeePage.getByRole("button", { name: "+1 tampon" }).click(),
    ]);

    // Une nouvelle page exclut le solde en mémoire du composant.
    await employeePage.reload();
    await expect(employeePage.getByText("Aucune caméra disponible")).toBeVisible();
    await lookup(1);

    await employeePage.goto("/s/stats");
    await expect(employeePage.getByRole("heading", { name: "Latence scanner" })).toBeVisible();
  } finally {
    await employeeContext.close();
  }
});
