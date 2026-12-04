// Drives NeoColorPicker (the app's colour popover) the way a user types a hex value.
export async function pickColor(page, selector, hex) {
  const trigger = page.locator(selector)
  await trigger.click()
  const popover = page.locator('.neo-color-popover')
  await popover.waitFor()
  const input = popover.getByRole('textbox', { name: '十六进制颜色' })
  await input.fill(hex)
  await input.press('Enter')
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'detached' })
}

/** The `#rrggbb` a colour trigger currently shows. */
export async function colorValue(page, selector) {
  return /#[0-9a-f]{6}$/.exec(await page.locator(selector).getAttribute('aria-label') || '')?.[0] || ''
}
