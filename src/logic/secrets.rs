
use crate::models::Error;
use crate::models::OAuth2Credentials;
use crate::models::ApiKeyCredentials ;

pub trait Secrets<T>{
    fn read(&self) -> Result<T, Error>;
    fn write(&mut self, creds: T) -> Result<(), Error>;
}


impl Secrets<OAuth2Credentials> for OAuth2Credentials{ 
    fn read(&self) -> Result<OAuth2Credentials, Error>{
        // Placeholder for actual logic to retrieve credentials
        // In a real implementation, this would involve securely fetching the credentials from storage
        Ok(self.clone())    
    }
    fn write(&mut self, creds: OAuth2Credentials) -> Result<(), Error>{
        // Placeholder for actual logic to store credentials
        // In a real implementation, this would involve securely saving the credentials to storage
        Ok(())
    }
}


impl Secrets<ApiKeyCredentials> for ApiKeyCredentials{  
    fn read(&self) -> Result<ApiKeyCredentials, Error>{
        // Placeholder for actual logic to retrieve API key credentials
        // In a real implementation, this would involve securely fetching the API key from storage
        Ok(self.clone())
    }
    fn write(&mut self, creds: ApiKeyCredentials) -> Result<(), Error>{
        // Placeholder for actual logic to store API key credentials
        // In a real implementation, this would involve securely saving the API key to storage
        Ok(())
    }
}