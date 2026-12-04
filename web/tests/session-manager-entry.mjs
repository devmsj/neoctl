// The session manager opens from the last row of the session list's flag filter menu (and from the app menu).
export async function openSessionManager(page) {
  await page.locator('.quick-actions').getByRole('button', { name: '按旗帜筛选', exact: true }).click()
  await page.getByRole('menu', { name: '按旗帜筛选' }).getByRole('menuitem', { name: '会话管理', exact: true }).click()
}

/** Administrators view other users' lists without flags: the app menu is their way in. */
export async function openSessionManagerFromAppMenu(page) {
  await page.locator('.sidebar').getByRole('button', { name: '应用菜单', exact: true }).click()
  await page.getByRole('menu', { name: '应用' }).getByRole('menuitem', { name: '会话管理', exact: true }).click()
}
