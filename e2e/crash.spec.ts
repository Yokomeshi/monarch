import { expect, test } from '@playwright/test'

// Not the fixture from helpers.ts, which fails a test when the page logs an error: these errors are the point.

test('an error in the running app is shown on the page, once, and can be dismissed', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Assistant' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) setTimeout(() => { throw new Error('the roof fell in') })
    void Promise.reject(new Error('and the floor gave way'))
  })
  const crash = page.locator('#crash')
  await expect(crash).toContainText('Monarch hit an error. Copy this text when you report it:')
  await expect(crash).toContainText('the roof fell in')
  await expect(crash).toContainText('Unhandled: and the floor gave way')
  expect((await crash.innerText()).split('the roof fell in')).toHaveLength(2) // said once, though thrown three times
  // The app is still there underneath, and the message goes away when dismissed.
  await crash.getByRole('button', { name: 'Dismiss' }).click()
  await expect(crash).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Assistant' })).toBeVisible()
})

test('a page whose code cannot be loaded says so, where it would be blank', async ({ page }) => {
  await page.route('**/assets/main-*.js', (route) => route.abort())
  await page.goto('/')
  await expect(page.locator('#crash')).toContainText('Could not load')
  await expect(page.locator('#crash')).toContainText('/assets/main-')
  await expect(page.getByRole('button', { name: 'Assistant' })).toHaveCount(0) // the app never started
})

test('a browser that cannot start 3D graphics is told so in plain words', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => setTimeout(() => { throw new Error('THREE.WebGLRenderer: Error creating WebGL context.') }))
  await expect(page.locator('#crash')).toContainText('Error creating WebGL context')
  await expect(page.locator('#crash')).toContainText('could not start 3D graphics (WebGL), which Monarch needs. Try another browser')
})

test('a broken picture does not raise the alarm', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const img = document.createElement('img')
    img.src = '/no-such-picture.png'
    document.body.appendChild(img)
  })
  await page.waitForTimeout(500)
  await expect(page.locator('#crash')).toHaveCount(0)
})
