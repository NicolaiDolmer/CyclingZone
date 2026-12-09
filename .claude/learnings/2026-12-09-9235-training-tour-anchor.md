# #9235 · Training onboarding anchor

The mobile tour fell back because constructing desktop JSX consumed the first row's anchor before the page selected the mobile layout. Render only the selected layout so its first eligible training control supplies the anchor.

The Playwright onboarding guard now checks that the anchor is unique, visible and belongs to the first training control at 390 and 1440 CSS pixels. The two viewports reproduce the old mobile failure and cover the existing desktop behavior.
