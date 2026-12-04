# yuki's notes

Personal blog at <https://kyokoxdev.github.io>, built with Jekyll and served by GitHub Pages.

## Write a post

Add a file to `_posts/` named `YYYY-MM-DD-some-title.md`:

```markdown
---
title: Some title
---

Your words here, in Markdown.
```

Commit and push. Pages rebuilds in a minute or two. You can also do this straight from the GitHub web editor.

Images go in `assets/img/`. Resize photos before adding them (about 1600px wide is plenty).

```liquid
{% include figure.html src="/assets/img/cat.jpg" alt="A cat asleep on a keyboard" caption="Mochi, helping." %}
```

or plain Markdown without a caption: `![A cat](/assets/img/cat.jpg)`.

## Edit other pages

- Projects: `_data/projects.yml`
- About: `about.md`
- Site name, description, links: `_config.yml`
- Look: `assets/css/style.css` (colours are the variables at the top)
- Aquarius: `aquarius/`. Add fish and decor in `sprites.js`.

## Preview locally

```sh
bundle config set --local path vendor/bundle
bundle install
bundle exec jekyll serve --livereload
```

Then open <http://localhost:4000>.
