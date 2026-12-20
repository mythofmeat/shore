import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import { box, createCharacter, replies, send, signIn, watchPage } from "./helpers.ts"

const why = (page: Page) => page.getByRole("textbox", { name: /^What was (good about|wrong with) it\?$/ })

const selectFrom = (page: Page, text: string, to: "words" | "footer") =>
  page.evaluate(
    ([wanted, end]) => {
      const reply = [...document.querySelectorAll("[data-message]")].at(-1)
      const within = document.createTreeWalker(reply?.querySelector("[data-words]") ?? document, NodeFilter.SHOW_TEXT)
      const letters: [Node, number][] = []
      for (let node = within.nextNode(); node !== null; node = within.nextNode()) {
        for (let at = 0; at < (node.nodeValue?.length ?? 0); at += 1) letters.push([node, at])
      }
      const from = letters
        .map(([node, at]) => node.nodeValue?.[at])
        .join("")
        .indexOf(wanted)
      const first = letters[from]
      const last = letters[from + wanted.length - 1]
      const time = reply?.querySelector("time")?.firstChild
      if (!first || !last || !time) throw new Error("there is nothing to select")
      if (end === "words") getSelection()?.setBaseAndExtent(...first, last[0], last[1] + 1)
      else getSelection()?.setBaseAndExtent(...first, time, time.nodeValue?.length ?? 0)
    },
    [text, to] as const,
  )

test("why a reply was liked or not stays as typed until it's saved, and is kept when the same is liked again", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "Mend the net")
  const reply = replies(page, "wren")
  await reply.hover()
  await reply.getByRole("button", { name: "Dislike", exact: true }).click()
  await why(page).fill("Too short")
  await page.getByRole("button", { name: "too long" }).click()
  await reply.getByText("Answer 1").click()
  await expect(why(page), "a click elsewhere doesn't lose it").toHaveValue("Too short")
  await page.keyboard.press("Escape")
  await expect(why(page)).toHaveCount(0)
  await reply.getByRole("button", { name: "Dislike", exact: true }).click()
  await expect(why(page), "Esc drops it").toHaveValue("")
  await reply.getByText("Answer 1").click()
  await expect(why(page), "with nothing typed, a click elsewhere closes it").toHaveCount(0)

  const toolbar = page.getByRole("toolbar", { name: "Selected text" })
  await selectFrom(page, "Mend the net", "words")
  await toolbar.getByRole("button", { name: "Like", exact: true }).click()
  await why(page).fill("Says what to do")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(why(page)).toHaveCount(0)
  const kept = reply.getByRole("button", { name: "Liked “Mend the net”: Says what to do" })
  await expect(kept).toBeVisible()
  await selectFrom(page, "Mend the net", "words")
  await toolbar.getByRole("button", { name: "Like", exact: true }).click()
  await expect(why(page)).toHaveValue("Says what to do")
  await page.keyboard.press("Escape")
  await page.reload()
  await expect(kept).toBeVisible()
  await check()
})

test("a selection that runs past a reply's end quotes only the reply", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "Mend the net")
  await selectFrom(page, "Mend", "footer")
  await page.getByRole("toolbar", { name: "Selected text" }).getByRole("button", { name: "Quote" }).click()
  await expect(box(page)).toHaveValue("> Mend the net\n\n")
  await check()
})

test("O opens what a reply did, and never likes it", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "Mend the net")
  await page.keyboard.press("Escape")
  await page.keyboard.press("o")
  await page.keyboard.press("Escape")
  await send(page, "tool loop fixture")
  await page.keyboard.press("Escape")
  const reply = replies(page, "wren")
  const steps = reply.last().locator("[data-slot=trace-collapsible-trigger]").first()
  await expect(steps).toHaveAttribute("aria-expanded", "false")
  await page.keyboard.press("o")
  await expect(steps).toHaveAttribute("aria-expanded", "true")
  await expect(reply.first().getByRole("button", { name: "Like", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  )
  await check()
})
