Feature: Replies
  A reply is what a character's model writes back to a message: its thinking if
  it has any, its words and its tool calls. A reply can take several rounds.
  Each round ends in tool calls, and the model reads their results in the next.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: Everyone who has the thread open sees a reply as it is written

    Scenario: A reply is shown as it comes
      Given the user has "Garden" open in two clients
      When ada writes a reply there
      Then both show its thinking, words and tool calls as they come

    Scenario: The user opens a thread in the middle of a reply
      Given ada is writing a reply in "Garden"
      When the user opens "Garden" in another client
      Then that client first shows what has been written so far
      And then shows the rest as it comes

    Scenario: The user prefers to read whole replies
      Given the user has turned off "Stream replies" in the web client
      When ada replies to a message sent from there
      Then that client shows the words once the reply has ended
      And any other client shows them as they come

    Scenario: The user closes the web client in the middle of a reply
      Given ada is writing a reply in "Garden"
      When the user closes the web client
      Then ada finishes the reply, and it is kept in the thread

  Rule: Each round of a reply is kept without waiting for the reply to end

    Scenario: The character uses a tool before it answers
      Given ada has written "Let me look." and called a tool
      When the tool has returned and ada is still writing
      Then the thread already keeps "Let me look.", the call and its result

  Rule: A reply is kept with the provider and model that wrote it

    Scenario: The user changes the model between two replies
      Given ada has replied in "Garden" with one model
      When the user chooses another model and sends a message
      Then each of the two replies is kept with the model that wrote it

  Rule: A reply that reaches its model's max_output_tokens ends there

    Scenario: A long reply reaches the limit
      Given ada is writing a reply to "shore msg send"
      When the reply reaches max_output_tokens
      Then what ada has written is kept as the reply
      And the command line says that the reply was cut off at max_output_tokens

    Scenario: The limit comes in the middle of a tool call
      Given ada is writing a tool call
      When the reply reaches max_output_tokens
      Then the unfinished call doesn't run
      And the thread shows it as a call that was cut off
      And the model isn't sent it with later messages

    Scenario: The limit comes after a tool call was finished
      Given ada has finished one tool call and is writing a second in the same answer
      When the reply reaches max_output_tokens
      Then neither call runs
      And the thread shows both as calls that were cut off
      And the model isn't sent them with later messages
