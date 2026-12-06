package com.orbitbot.service;
public class PersistenceConflictException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    public PersistenceConflictException() { super("This document changed on another device. Keep your draft and resolve the conflict before saving."); }
}
