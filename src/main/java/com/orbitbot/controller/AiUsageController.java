package com.orbitbot.controller;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import com.orbitbot.dto.AiUsageResponse;
import com.orbitbot.security.AppUserDetails;
import com.orbitbot.security.GuestSessionService;
import com.orbitbot.service.AiUsageService;
import com.orbitbot.service.DocumentOwner;

@RestController
public class AiUsageController {
    private final AiUsageService usage;
    private final GuestSessionService guests;

    public AiUsageController(AiUsageService usage, GuestSessionService guests) {
        this.usage = usage;
        this.guests = guests;
    }

    @GetMapping("/api/ai/usage")
    public ResponseEntity<AiUsageResponse> usage(@AuthenticationPrincipal AppUserDetails principal,
            HttpSession session, HttpServletRequest request) {
        DocumentOwner owner = principal == null
                ? DocumentOwner.guest(guests.getOrCreateGuestId(session))
                : DocumentOwner.user(principal.userId());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(usage.usage(owner, request.getRemoteAddr()));
    }
}
