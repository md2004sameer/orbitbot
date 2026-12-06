package com.orbitbot.service;

import java.util.concurrent.Flow;
import java.util.function.Consumer;
import java.util.regex.Pattern;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

final class DeepSeekStream implements Flow.Subscriber<String> {
    private static final Pattern ANSWER_PREFIX = Pattern.compile("^\\s*\\{\\s*\"answer\"\\s*:\\s*\"");
    private static final int MAX_RESPONSE_LENGTH = 192_000;

    private final ObjectMapper mapper;
    private final Consumer<String> preview;
    private final StringBuilder content = new StringBuilder();
    private JsonNode usage;
    private String published = "";
    private boolean done;
    private boolean malformed;

    DeepSeekStream(ObjectMapper mapper, Consumer<String> preview) {
        this.mapper = mapper;
        this.preview = preview;
    }

    @Override
    public void onSubscribe(Flow.Subscription subscription) {
        subscription.request(Long.MAX_VALUE);
    }

    @Override
    public void onNext(String line) {
        if (!line.startsWith("data:") || done || malformed) return;
        String data = line.substring(5).strip();
        if ("[DONE]".equals(data)) {
            done = true;
            return;
        }
        try {
            JsonNode event = mapper.readTree(data);
            if (event.path("usage").isObject()) usage = event.path("usage");
            JsonNode delta = event.at("/choices/0/delta/content");
            if (delta.isString()) {
                content.append(delta.stringValue());
                malformed = content.length() > MAX_RESPONSE_LENGTH;
                if (!malformed) publishAnswer();
            }
        } catch (RuntimeException exception) {
            malformed = true;
        }
    }

    private void publishAnswer() {
        var prefix = ANSWER_PREFIX.matcher(content);
        if (!prefix.find()) return;
        int start = prefix.end();
        int end = start;
        boolean finished = false;
        while (end < content.length() && end - start < 12_000) {
            char character = content.charAt(end);
            if (character == '"') {
                finished = true;
                break;
            }
            if (character == '\\') {
                if (end + 1 >= content.length()) break;
                int escapeLength = content.charAt(end + 1) == 'u' ? 6 : 2;
                if (end + escapeLength > content.length()) break;
                end += escapeLength;
            } else {
                end++;
            }
        }
        String answer;
        try {
            answer = mapper.readTree("\"" + content.substring(start, end) + "\"").stringValue();
        } catch (RuntimeException exception) {
            return;
        }
        if (!answer.equals(published) && (published.isEmpty() || finished || answer.length() >= published.length() + 8)) {
            published = answer;
            preview.accept(answer);
        }
    }

    @Override
    public void onError(Throwable failure) {
        // HttpClient reports transport failures through the response future.
    }

    @Override
    public void onComplete() {
    }

    Result result() {
        return new Result(content.toString(), usage, done && !malformed);
    }

    record Result(String content, JsonNode usage, boolean complete) {}
}
