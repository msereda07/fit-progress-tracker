use crate::models::subject::{Material, Subject};
use crate::models::ApiKeyCredentials;

struct LLMManager {
    // Placeholder for any fields that might be needed to manage LLM connections, such as API clients, credentials, etc.
    creds: ApiKeyCredentials,
    pub prompt: String,
    status: bool, //connected - 1, disconnected - 0
}



impl LLMManager {
    pub fn new(creds: ApiKeyCredentials, prompt: String) -> Self {
        LLMManager {
            creds,
            prompt,
            status: false,
        }
    }
    pub fn set_prompt(&mut self, prompt: String) {
        self.prompt = prompt;
    }
    
    pub fn attempt_login(&self) -> Result<(), String> {
        // login using self.creds
        // Placeholder for actual login logic
        // In a real implementation, this would involve making API calls to the respective provider
        // using the provided API key and handling the response accordingly.
       // For now, we'll just simulate a successful login.
        Ok(())
    }
    
    pub fn rate_material_complexity(material: &Material) -> u8 {//0-10
        // Placeholder for actual complexity rating logic
        // In a real implementation, this could involve analyzing the material's content,
        // structure, and other factors to determine its complexity.
        
        // For now, we'll just return a fixed complexity rating.
        5
    }
    pub fn rate_subject_difficulty(subject: &Subject) -> u8 {//0-10
        // Placeholder for actual difficulty rating logic
        // In a real implementation, this could involve analyzing the subject's content,
        // structure, and other factors to determine its difficulty.

        // For now, we'll just return a fixed difficulty rating.
        5
    }
}


