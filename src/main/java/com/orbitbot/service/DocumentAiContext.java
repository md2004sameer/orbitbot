package com.orbitbot.service;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import tools.jackson.databind.JsonNode;

public record DocumentAiContext(String text, List<Source> sources, boolean limited) {
    public static final DocumentAiContext EMPTY = new DocumentAiContext("", List.of(), false);
    private static final Pattern WORD = Pattern.compile("[\\p{L}\\p{N}]{3,}");
    private static final Set<String> COMMON_WORDS = Set.of(
            "and", "are", "can", "could", "document", "does", "for", "from", "give", "how", "our",
            "please", "section", "show", "summarize", "summary", "tell", "the", "this", "what", "when",
            "where", "which", "who", "why", "with", "would", "you");

    public record Source(String id, String label, String blockId, String quote) {}
    private record Section(int position, String label, String blockId, String body) {
        String id() {
            return "S" + (position + 1);
        }

        String heading() {
            return "[" + id() + "] " + label + "\n";
        }
    }

    static DocumentAiContext selection(String selectedText, String scope, String instruction) {
        if (selectedText == null || selectedText.isBlank()) return EMPTY;
        Set<String> terms = words(instruction);
        String passage = selectedText.lines().filter(line -> !line.isBlank())
                .max(Comparator.comparingInt(line -> score(line, terms))).orElse(selectedText);
        String quote = excerptNearMatch(passage.strip(), terms, 240).strip();
        String label = "section".equals(scope) ? "Current section" : "Selected passage";
        return new DocumentAiContext("", List.of(new Source("S1", label, null, quote)), false);
    }

    public static String referenceExcerpt(String text, String instruction) {
        return excerptNearMatch(text, words(instruction), 1200);
    }

    static DocumentAiContext select(JsonNode structure, String plainText, List<String> headings,
            String instruction, int budget) {
        List<Section> sections = structure != null && structure.path("content").isArray()
                ? structuredSections(structure) : List.of();
        if (sections.isEmpty()) sections = plainSections(plainText, headings);
        if (sections.isEmpty()) return EMPTY;
        int total = sections.stream().mapToInt(section -> bytes(section.heading()) + bytes(section.body()) + 2).sum();
        boolean limited = total > budget;
        List<Section> chosen = sections;
        Set<String> terms = words(instruction);
        StringBuilder text = new StringBuilder();
        if (limited) {
            text.append("Partial document excerpts. Say when they are insufficient to answer.\n\n");
            if (bytes(text.toString()) >= budget) return new DocumentAiContext("", List.of(), true);
            Map<Integer, Integer> scores = new HashMap<>();
            for (Section section : sections) {
                scores.put(section.position(), 3 * score(section.body(), terms) + score(section.label(), terms));
            }
            int count = Math.min(sections.size(), Math.min(12, Math.max(1, budget / 300)));
            var ranked = sections.stream().filter(section -> scores.get(section.position()) > 0)
                    .sorted(Comparator.comparingInt((Section section) -> scores.get(section.position())).reversed())
                    .limit(count).toList();
            var sample = new ArrayList<>(ranked);
            for (int index = 0; index < count && sample.size() < count; index++) {
                int position = count == 1 ? 0 : index * (sections.size() - 1) / (count - 1);
                Section section = sections.get(position);
                if (!sample.contains(section)) sample.add(section);
            }
            chosen = sample.stream().sorted(Comparator.comparingInt(Section::position)).toList();
        }

        int remaining = budget - bytes(text.toString());
        var sources = new ArrayList<Source>();
        for (int index = 0; index < chosen.size(); index++) {
            Section section = chosen.get(index);
            String heading = section.heading();
            int available = remaining - bytes(heading) - 2;
            if (limited) {
                available = remaining / (chosen.size() - index) - bytes(heading) - 2;
            }
            if (available <= 0) continue;
            String excerpt = section.body();
            if (limited && bytes(excerpt) > available) {
                excerpt = excerptNearMatch(excerpt, terms, available);
            }
            if (excerpt.isBlank()) continue;
            text.append(heading).append(excerpt).append("\n\n");
            remaining -= bytes(heading) + bytes(excerpt) + 2;
            String quote = excerptNearMatch(excerpt, terms, 240).strip();
            sources.add(new Source(section.id(), section.label(), section.blockId(), quote));
        }
        return new DocumentAiContext(text.toString(), sources, limited);
    }

    private static List<Section> structuredSections(JsonNode structure) {
        var sections = new ArrayList<Section>();
        String heading = null;
        String headingBlockId = null;
        boolean headingHasPassage = true;
        for (JsonNode block : structure.path("content")) {
            StringBuilder blockText = new StringBuilder();
            appendText(block, blockText);
            String content = blockText.toString().strip();
            if (content.isEmpty()) continue;
            if ("heading".equals(block.path("type").stringValue())) {
                if (!headingHasPassage) addSection(sections, heading, headingBlockId, heading);
                heading = content;
                headingBlockId = block.path("attrs").path("blockId").stringValue();
                headingHasPassage = false;
            } else {
                addSection(sections, heading, block.path("attrs").path("blockId").stringValue(), content);
                headingHasPassage = true;
            }
        }
        if (!headingHasPassage) addSection(sections, heading, headingBlockId, heading);
        return sections;
    }

    private static List<Section> plainSections(String plainText, List<String> headings) {
        var sections = new ArrayList<Section>();
        String heading = null;
        boolean headingHasPassage = true;
        int headingIndex = 0;
        for (String line : plainText.lines().toList()) {
            if (line.isBlank()) continue;
            if (headingIndex < headings.size() && line.strip().equals(headings.get(headingIndex))) {
                if (!headingHasPassage) addSection(sections, heading, null, heading);
                heading = line.strip();
                headingHasPassage = false;
                headingIndex++;
            } else {
                addSection(sections, heading, null, line.strip());
                headingHasPassage = true;
            }
        }
        if (!headingHasPassage) addSection(sections, heading, null, heading);
        return sections;
    }

    private static void addSection(List<Section> sections, String heading, String blockId, String text) {
        String label = heading == null ? "Passage " + (sections.size() + 1) : utf8Prefix(heading, 200);
        sections.add(new Section(sections.size(), label, blockId, text));
    }

    private static void appendText(JsonNode node, StringBuilder text) {
        switch (node.path("type").stringValue("")) {
            case "text" -> text.append(node.path("text").stringValue(""));
            case "hardBreak" -> text.append('\n');
            case "image" -> {
                var attrs = node.path("attrs");
                text.append(attrs.path("alt").stringValue("Image")).append(' ')
                        .append(attrs.path("src").stringValue("")).append('\n');
            }
            default -> {
                for (JsonNode child : node.path("content")) appendText(child, text);
                if (node.path("content").isArray() && !text.isEmpty()
                        && text.charAt(text.length() - 1) != '\n') text.append('\n');
            }
        }
    }

    private static Set<String> words(String text) {
        var words = new HashSet<String>();
        var matcher = WORD.matcher(text.toLowerCase(Locale.ROOT));
        while (matcher.find()) {
            String word = matcher.group();
            if (!COMMON_WORDS.contains(word)) words.add(word);
        }
        return words;
    }

    private static int score(String text, Set<String> terms) {
        if (terms.isEmpty()) return 0;
        var matcher = WORD.matcher(text.toLowerCase(Locale.ROOT));
        var matches = new HashSet<String>();
        while (matcher.find() && matches.size() < terms.size()) {
            if (terms.contains(matcher.group())) matches.add(matcher.group());
        }
        return matches.size();
    }

    private static String excerptNearMatch(String text, Set<String> terms, int budget) {
        String lower = text.toLowerCase(Locale.ROOT);
        String best = "";
        int bestScore = 0;
        var matcher = WORD.matcher(lower);
        var visited = new HashSet<String>();
        while (matcher.find() && visited.size() < terms.size()) {
            String word = matcher.group();
            if (!terms.contains(word) || !visited.add(word)) continue;
            // Lowercasing can change the UTF-16 length of a string.
            if (lower.length() != text.length()) break;
            int start = Math.max(0, matcher.start() - budget / 8);
            if (Character.isLowSurrogate(text.charAt(start))) start++;
            String excerpt = utf8Prefix(text.substring(start), budget);
            int score = score(excerpt, terms);
            if (score > bestScore) {
                bestScore = score;
                best = excerpt;
            }
        }
        return bestScore == 0 ? utf8Prefix(text, budget) : best;
    }

    static int bytes(String value) {
        return value.getBytes(StandardCharsets.UTF_8).length;
    }

    private static String utf8Prefix(String value, int budget) {
        int index = 0;
        while (index < value.length()) {
            int codePoint = value.codePointAt(index);
            int size = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
            if (budget < size) break;
            index += Character.charCount(codePoint);
            budget -= size;
        }
        return value.substring(0, index);
    }
}
