Feature: Replies in the thread view
  A reply is shown while the model writes it, together with the work that led
  to it: the model's thinking, and the tools the character used. When a reply
  fails or never comes, the thread says so and offers to ask again.

  Background:
    Given the web client is open on the character "ada"
    And the thread "Garden" is open

  Rule: A reply is shown from the moment the user asks for it

    Scenario: A message appears as soon as it is sent
      When the user sends a message
      Then the message is in the thread at once
      And below it ada is shown as responding, before the first word has come

    Scenario: The words of a reply come in
      Given ada is writing a reply
      When more of the reply is written
      Then the new words are added to what is already shown
      And what the user has opened in the reply stays open, also once it is finished

  Rule: What the character did before it answered is part of the reply

    Scenario: The model's thinking
      Given the model shares its thinking
      When ada is thinking before its answer
      Then the thinking is shown as it is written
      And it folds away under "Reasoning" once ada goes on

    Scenario: Thinking that the provider keeps to itself
      Given the provider of the model hides its thinking
      When ada has thought before its answer
      Then the reply says that the provider has hidden the reasoning

    Scenario: A tool call in a reply
      When ada uses a tool
      Then the reply has the tool's name, the first thing it was given and whether it is running, done or failed
      And opening it shows all that went in and what came out

    Scenario: A long command is written
      When ada is writing a long command for a tool
      Then the command is shown while it is written, at its newest line
      And it folds away once the tool runs

    Scenario: Several steps in a row are summed up
      Given ada has thought and used 3 tools in a row, and one of the tools failed
      When the reply is finished
      Then the steps are folded into one line that says how many tools were used and that one failed

  Rule: The user chooses how much of the thread's detail is shown

    Scenario Outline: Pictures are turned off
      Given the user has turned off "Inline images" on the Appearance page
      When the user looks at <what has a picture>
      Then the picture's name stands in its place

      Examples:
        | what has a picture                               |
        | a message that they sent with a picture          |
        | a reply that has a picture among its words       |
        | a reply with a picture that its words don't name |
        | the opened call of a tool that returned one      |

    Scenario: Details of each reply are turned on
      Given the user has turned on "Message metadata" on the Appearance page
      When ada finishes a reply
      Then below the reply are the model that wrote it, the tokens it used and how long it took

    Scenario: What the model was sent with a message
      Given Shore put a note for the model with the user's message
      When the user looks at the message
      Then the note is shown word for word, before or after the message as the model reads it
      And a note the model was sent in place of the user's words is marked as such

  Rule: A reply that breaks off says so where it stopped

    Scenario: A failed reply says so below what was written
      Given ada has written part of a reply
      When the model's provider fails
      Then the part that was written stays in the thread
      And it says that the reply failed partway through, and why

    Scenario: A command is cut off before it ran
      Given ada is writing a command for a tool
      When the reply breaks off
      Then the command is shown open, marked as cut off before it ran
      And it can be copied

  Rule: A message that has no reply can be answered at any time

    Scenario: A message was left without a reply
      Given the last message in "Garden" is the user's, and no reply to it is on its way
      When the user looks at the end of the thread
      Then "Generate reply" is offered

    Scenario: Nothing came of the reply
      Given the reply to the user's message failed before ada had written anything
      When the user looks at the end of the thread
      Then the reason is there, with "Try again" and "Dismiss"

    Scenario: Trying again with another login
      Given a reply has failed, and the model's provider has another login that can be used
      When the user chooses that login under "Try again with"
      Then Shore uses that login for the provider from now on
      And the reply is asked for again

    Scenario: A reply fails in a thread the user has left
      Given ada is writing a reply in "Garden" and the user has opened the thread "Roof"
      When the reply in "Garden" fails
      Then the user is told that it failed in "Garden", and why
      And the reason and "Try again" are waiting in "Garden"
