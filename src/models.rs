pub mod subject;
pub enum Error{
    MasterPasswordError,
    InvalidCredentialsError,
    StorageProviderError,
}

pub enum Provider {
    Gemini,
    ChatGPT,
    Anthropic,
    Ollama
}
pub enum AuthMethod{
    Login(LoginCredentials),
    OAuth2(OAuth2Credentials),
}
pub struct LoginCredentials{
    pub username: String,
    pub password: String,
}
#[derive(Clone)]
pub struct OAuth2Credentials{
    pub client_id: String,
    pub client_secret: String,
}
#[derive(Clone)]
pub struct ApiKeyCredentials{
    pub provider: String,
    pub api_key: String,
}
