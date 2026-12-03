// Exercise the platform entry point instead of dispatching internal events.
export async function openGlobalSettings(page) {
  // Pages are a dialog over the chat; the entry points sit underneath it.
  const close = page.locator('.page-modal-close')
  if (await close.count()) { await close.click(); await page.locator('.page-modal').waitFor({ state: 'detached' }) }
  await page.waitForFunction(() => [...document.querySelectorAll('.sidebar-actions-trigger,.mobile-nav-menu > summary')].some(el => el.getBoundingClientRect().width > 0))
  const native = page.locator('neo-window-chrome [data-settings-action]')
  if (await native.isVisible()) { await native.click(); return }
  // On phones the sidebar is a closed drawer (off screen and inert): use the top bar menu instead.
  if (await page.locator('.sidebar-actions-trigger').evaluate(el => el.getClientRects().length > 0 && !el.closest('[inert]') && el.getBoundingClientRect().right > 0).catch(() => false)) {
    const menu = page.locator('.sidebar-actions-menu')
    if (!await menu.isVisible()) await page.locator('.sidebar-actions-trigger').click()
    await menu.getByRole('menuitem', { name: '全局配置', exact: true }).click()
    return
  }
  await page.locator('.mobile-nav-menu > summary').click()
  await page.locator('.mobile-nav-menu').getByRole('button', { name: '全局配置', exact: true }).click()
}
