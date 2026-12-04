package com.orbitbot.repository;
import com.orbitbot.model.UserPreferences;
import org.springframework.data.jpa.repository.JpaRepository;
public interface UserPreferencesRepository extends JpaRepository<UserPreferences, String> {}
