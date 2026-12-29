package com.gitnote.app.core.markdown

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownParserTest {
    @Test
    fun parses_headings_paragraphs_and_rules() {
        val blocks = MarkdownParser.parse(
            """
            # Title

            Intro **bold** and *italic* with `code`.

            Setext
            ------

            ---
            """.trimIndent(),
        )
        assertEquals(4, blocks.size)
        val heading1 = blocks[0] as MdBlock.Heading
        assertEquals(1, heading1.level)
        assertEquals("Title", heading1.plainText())
        val paragraph = blocks[1] as MdBlock.Paragraph
        assertTrue(paragraph.inlines.any { it is MdInline.Bold })
        assertTrue(paragraph.inlines.any { it is MdInline.Italic })
        assertTrue(paragraph.inlines.any { it is MdInline.Code })
        assertEquals(2, (blocks[2] as MdBlock.Heading).level)
        assertEquals(MdBlock.ThematicBreak, blocks[3])
    }

    @Test
    fun parses_code_fences_with_language_and_preserves_content() {
        val markdown = "```kotlin\nfun main() {\n    println(\"hi\")\n}\n```\n"
        val blocks = MarkdownParser.parse(markdown)
        assertEquals(1, blocks.size)
        val code = blocks[0] as MdBlock.CodeBlock
        assertEquals("kotlin", code.language)
        assertTrue(code.code.contains("println(\"hi\")"))
        assertTrue(code.code.contains("    "))
    }

    @Test
    fun parses_nested_lists_and_tasks() {
        val blocks = MarkdownParser.parse(
            """
            - first
              - nested
            - [x] done
            - [ ] todo

            1. one
            2. two
            """.trimIndent(),
        )
        val firstList = blocks[0] as MdBlock.ListBlock
        assertEquals(4, firstList.items.size)
        assertEquals(0, firstList.items[0].depth)
        assertEquals(1, firstList.items[1].depth)
        assertEquals(true, firstList.items[2].checked)
        assertEquals(false, firstList.items[3].checked)
        val ordered = blocks[1] as MdBlock.ListBlock
        assertEquals("1.", ordered.items[0].marker)
        assertEquals("2.", ordered.items[1].marker)
    }

    @Test
    fun parses_tables_quotes_and_images() {
        val blocks = MarkdownParser.parse(
            """
            > quoted **text**

            | Name | Value |
            | :--- | ---: |
            | A | 1 |
            | B | 2 |

            ![Screenshot](docs/shot.png)

            <img src="https://example.com/a.png" alt="html image">
            """.trimIndent(),
        )
        val quote = blocks[0] as MdBlock.Quote
        assertTrue((quote.blocks[0] as MdBlock.Paragraph).inlines.any { it is MdInline.Bold })
        val table = blocks[1] as MdBlock.Table
        assertEquals(2, table.headers.size)
        assertEquals(MdAlign.START, table.alignments[0])
        assertEquals(MdAlign.END, table.alignments[1])
        assertEquals(2, table.rows.size)
        val image = blocks[2] as MdBlock.ImageBlock
        assertEquals("Screenshot", image.alt)
        assertEquals("docs/shot.png", image.url)
        val htmlImage = blocks[3] as MdBlock.ImageBlock
        assertEquals("html image", htmlImage.alt)
        assertEquals("https://example.com/a.png", htmlImage.url)
    }

    @Test
    fun parses_inline_links_references_strike_and_strips_unsafe_html() {
        val blocks = MarkdownParser.parse(
            """
            Read [docs](https://example.com/docs) or [guide][g].
            ~~old~~ and <b>safe</b> text <script>alert(1)</script> end.

            [g]: https://example.com/guide
            """.trimIndent(),
        )
        val paragraph = blocks[0] as MdBlock.Paragraph
        val links = paragraph.inlines.filterIsInstance<MdInline.Link>()
        assertEquals("https://example.com/docs", links[0].url)
        assertEquals("https://example.com/guide", links[1].url)
        assertTrue(paragraph.inlines.any { it is MdInline.Strike })
        val text = paragraph.plainText()
        assertTrue(text.contains("safe"))
        assertTrue(!text.contains("alert"))
        assertTrue(!text.contains("<b>"))
    }

    @Test
    fun groups_html_badges_into_one_paragraph() {
        val blocks = MarkdownParser.parse(
            """
            <p>
              <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-blue"></a>
              <img alt="No account" src="https://img.shields.io/badge/no%20account-none-green">
            </p>
            """.trimIndent(),
        )
        assertTrue(blocks.none { it is MdBlock.ImageBlock })
        val paragraph = blocks.filterIsInstance<MdBlock.Paragraph>().single()
        assertEquals(2, paragraph.inlines.filterIsInstance<MdInline.Image>().size)
    }

    @Test
    fun strips_github_alert_marker_inside_quotes() {
        val blocks = MarkdownParser.parse(
            """
            > [!WARNING]
            > Do not use in production.
            """.trimIndent(),
        )
        val quote = blocks.single() as MdBlock.Quote
        val paragraph = quote.blocks.single() as MdBlock.Paragraph
        assertEquals("Do not use in production.", paragraph.plainText().trim())
    }

    @Test
    fun resolves_relative_and_unsafe_urls() {
        assertEquals(
            "https://raw.githubusercontent.com/acme/notely/main/docs/a.png",
            MarkdownUrls.resolveImage("./docs/a.png", "acme", "notely", "main"),
        )
        assertEquals(
            "https://raw.githubusercontent.com/acme/notely/main/docs/a.png",
            MarkdownUrls.resolveImage("https://github.com/acme/notely/blob/main/docs/a.png?raw=true", "acme", "notely", "main"),
        )
        assertNull(MarkdownUrls.resolveImage("javascript:alert(1)", "acme", "notely", "main"))
        assertNull(MarkdownUrls.resolveImage("data:image/png;base64,aaaa", "acme", "notely", "main"))

        assertEquals(
            "https://github.com/acme/notely/blob/main/docs/guide.md#install",
            MarkdownUrls.resolveLink("./docs/guide.md#install", "acme", "notely", "main"),
        )
        assertEquals("https://example.com/x", MarkdownUrls.resolveLink("https://example.com/x", "acme", "notely", "main"))
        assertNull(MarkdownUrls.resolveLink("javascript:alert(1)", "acme", "notely", "main"))
        assertNull(MarkdownUrls.resolveLink("#local", "acme", "notely", "main"))
    }

    @Test
    fun parses_html_blocks_with_image_height_and_links_and_bare_urls() {
        val blocks = MarkdownParser.parse(
            """
            <div align="center">
              <img src="docs/logo.png" alt="Logo" height="45">
              <a href="https://example.com/docs">Documentation</a>
            </div>

            Visit https://example.com/guide for details.
            """.trimIndent(),
        )
        val image = blocks.filterIsInstance<MdBlock.ImageBlock>().first()
        assertEquals("docs/logo.png", image.url)
        assertEquals("Logo", image.alt)
        assertEquals(45, image.heightDp)
        val links = blocks.filterIsInstance<MdBlock.Paragraph>().flatMap { it.inlines }.filterIsInstance<MdInline.Link>()
        assertTrue(links.any { it.url == "https://example.com/docs" })
        assertTrue(links.any { it.url == "https://example.com/guide" })
    }

    @Test
    fun identifies_badges_but_keeps_screenshots() {
        assertTrue(MarkdownUrls.isBadge("https://img.shields.io/badge/Python-snow", "Python"))
        assertTrue(MarkdownUrls.isBadge("https://github.com/acme/notely/actions/workflows/ci.yml/badge.svg", "CI"))
        assertTrue(MarkdownUrls.isBadge("https://api.producthunt.com/widgets/embed-image/v1/featured.svg", "Product Hunt"))
        assertTrue(!MarkdownUrls.isBadge("https://cdn.example.com/docs/screenshot.png", "应用截图"))
        assertTrue(!MarkdownUrls.isBadge("https://github.com/acme/notely", "项目主页"))
    }

    @Test
    fun resolves_relative_urls_against_readme_directory() {
        assertEquals(
            "https://raw.githubusercontent.com/acme/notely/main/docs/images/a.png",
            MarkdownUrls.resolveImage("./images/a.png", "acme", "notely", "main", baseDir = "docs"),
        )
        assertEquals(
            "https://raw.githubusercontent.com/acme/notely/main/docs/assets/logo.png",
            MarkdownUrls.resolveImage("../assets/logo.png", "acme", "notely", "main", baseDir = "docs/zh"),
        )
        assertEquals(
            "https://raw.githubusercontent.com/acme/notely/main/assets/logo.png",
            MarkdownUrls.resolveImage("../../assets/logo.png", "acme", "notely", "main", baseDir = "docs/zh"),
        )
        assertEquals(
            "https://raw.githubusercontent.com/acme/notely/main/cover.png",
            MarkdownUrls.resolveImage("/cover.png", "acme", "notely", "main", baseDir = "docs"),
        )
        assertNull(MarkdownUrls.resolveImage("../../escape.png", "acme", "notely", "main", baseDir = "docs"))

        assertEquals(
            "https://github.com/acme/notely/blob/main/docs/guide/start.md#install",
            MarkdownUrls.resolveLink("./guide/start.md#install", "acme", "notely", "main", baseDir = "docs"),
        )
    }

    private fun MdBlock.Heading.plainText(): String = inlines.plain()
    private fun MdBlock.Paragraph.plainText(): String = inlines.plain()

    private fun List<MdInline>.plain(): String = joinToString("") { node ->
        when (node) {
            is MdInline.Text -> node.text
            is MdInline.Code -> node.text
            is MdInline.Bold -> node.children.plain()
            is MdInline.Italic -> node.children.plain()
            is MdInline.BoldItalic -> node.children.plain()
            is MdInline.Strike -> node.children.plain()
            is MdInline.Link -> node.children.plain()
            is MdInline.Image -> node.alt
            MdInline.LineBreak -> "\n"
        }
    }
}
