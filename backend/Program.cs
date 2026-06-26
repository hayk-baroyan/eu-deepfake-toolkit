var builder = WebApplication.CreateBuilder(args);

// 1. REGISTER CONTROLLERS: This makes your VerificationController actually work
builder.Services.AddControllers();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

// 2. DEFINE THE CORS POLICY: This tells .NET who is allowed to talk to it
builder.Services.AddCors(options =>
{
    options.AddPolicy("AllowReactFrontend",
        policy =>
        {
            // Make sure this matches your Vite URL exactly
            policy.WithOrigins("http://localhost:5173") 
                  .AllowAnyHeader()
                  .AllowAnyMethod();
        });
});

var app = builder.Build();

// Configure the HTTP request pipeline.
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

// 3. DISABLE HTTPS REDIRECTION: We comment this out so it stops blocking your HTTP fetch
// app.UseHttpsRedirection();

// 4. APPLY THE CORS POLICY: Now it works because we defined it up top!
app.UseCors("AllowReactFrontend");

app.UseAuthorization();

// 5. MAP CONTROLLERS: This routes the HTTP traffic to your VerificationController
app.MapControllers();

app.Run();