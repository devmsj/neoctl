// A session's title as shown: '设计' is dropped and the model's placeholder 'neo' counts as no title.
export function cleanSessionTitle(value) {
  const title = String(value || '').replace(/设计/g, '').trim()
  return title === 'neo' ? '' : title
}
